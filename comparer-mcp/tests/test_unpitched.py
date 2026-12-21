"""CMP-5: unpitched (percussion) notes are compared by display position, with no MIDI number."""

import pytest

from comparer_mcp.engine import compare

from .xmlbuild import measure, n, part, score


def _drum(*notes) -> str:
    return score(part("P1", "Drums", measure("1", *notes, time="4/4")))


def _one(display="E4", ql=4.0) -> str:
    return _drum(n(unpitched=display, ql=ql))


class TestUnpitched:
    def test_one_percussion_note_compared_with_itself_scores_one(self):
        result = compare(_one(), _one())

        assert result.similarity_score == pytest.approx(1.0)
        (note_diff,) = result.part_diffs[0].measure_diffs[0].note_diffs
        assert note_diff.operation == "MATCH"
        assert note_diff.reference.pitch == "E4"
        assert note_diff.reference.midi is None

    def test_a_moved_percussion_note_is_a_pitch_change_without_an_interval(self):
        result = compare(_one("E4"), _one("C5"))

        (note_diff,) = result.part_diffs[0].measure_diffs[0].note_diffs
        assert note_diff.operation == "PITCH_CHANGE"
        assert note_diff.interval_error is None

    def test_a_percussion_chord_is_compared(self):
        chord = _drum(n(unpitched="F4", ql=4.0), n(unpitched="C5", ql=4.0, chord=True))
        other = _drum(n(unpitched="F4", ql=4.0), n(unpitched="G5", ql=4.0, chord=True))

        assert compare(chord, chord).similarity_score == pytest.approx(1.0)
        (note_diff,) = compare(chord, other).part_diffs[0].measure_diffs[0].note_diffs
        assert note_diff.operation == "PITCH_CHANGE"
        assert note_diff.reference.pitch == "F4,C5"

    def test_a_pitched_note_against_an_unpitched_one_is_a_pitch_change(self):
        pitched = _drum(n("E4", ql=4.0))

        (note_diff,) = compare(pitched, _one("E4")).part_diffs[0].measure_diffs[0].note_diffs
        assert note_diff.operation == "PITCH_CHANGE"
