"""P3: a <forward> gap in a voice equals an explicit rest of the same length."""

import pytest

from comparer_mcp.engine import compare

from .xmlbuild import backup, forward, measure, n, part, score


def _two_voices(*lower) -> str:
    return score(part("P1", "Piano", measure("1", n("E5", 4.0, voice="1"), backup(4.0), *lower, time="4/4")))


def _ops(result):
    return [ndiff.operation for pd in result.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs]


class TestForward:
    def test_a_leading_forward_equals_an_explicit_rest(self):
        with_forward = _two_voices(forward(2.0, "2"), n("C4", 2.0, voice="2"))
        with_rest = _two_voices(n(None, 2.0, voice="2"), n("C4", 2.0, voice="2"))

        result = compare(with_rest, with_forward)

        assert set(_ops(result)) == {"MATCH"}
        assert result.similarity_score == pytest.approx(1.0)
        assert compare(with_forward, with_rest).similarity_score == pytest.approx(1.0)

    def test_a_trailing_forward_equals_an_explicit_rest(self):
        with_forward = _two_voices(n("C4", 2.0, voice="2"), forward(2.0, "2"))
        with_rest = _two_voices(n("C4", 2.0, voice="2"), n(None, 2.0, voice="2"))

        assert set(_ops(compare(with_rest, with_forward))) == {"MATCH"}

    def test_a_gap_against_a_note_is_still_a_difference(self):
        with_forward = _two_voices(forward(2.0, "2"), n("C4", 2.0, voice="2"))
        with_note = _two_voices(n("A3", 2.0, voice="2"), n("C4", 2.0, voice="2"))

        assert "REST_CHANGE" in _ops(compare(with_note, with_forward))
