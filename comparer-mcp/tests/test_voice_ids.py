"""CMP-11: voice IDs that are not numbers are mapped to stable ordinals."""

import jsonschema
import pytest

from comparer_mcp.engine import compare
from comparer_mcp.measure_comparator import voice_ordinals
from comparer_mcp.presenter import COMPARISON_OUTPUT_SCHEMA

from .xmlbuild import backup, measure, n, part, score


def _two_voices(lower: str = "C4", second_voice: str = "a") -> str:
    return score(
        part(
            "P1",
            "Piano",
            measure(
                "1",
                n("E5", 4.0, voice="1"),
                backup(4.0),
                n(lower, 4.0, voice=second_voice),
                time="4/4",
            ),
        )
    )


class TestVoiceIds:
    def test_voices_1_and_a_compared_with_itself_score_one_and_validate(self):
        xml = _two_voices()

        result = compare(xml, xml)

        assert result.similarity_score == pytest.approx(1.0)
        jsonschema.validate(result.to_dict(), COMPARISON_OUTPUT_SCHEMA)
        assert sorted(ndiff.voice for ndiff in result.part_diffs[0].measure_diffs[0].note_diffs) == [1, 2]

    def test_a_change_in_voice_a_is_attributed_to_its_ordinal(self):
        result = compare(_two_voices("C4"), _two_voices("D4"))

        (change,) = [ndiff for ndiff in result.part_diffs[0].measure_diffs[0].note_diffs if ndiff.operation != "MATCH"]
        assert (change.voice, change.operation) == (2, "PITCH_CHANGE")


class TestVoiceOrdinals:
    def test_numbers_keep_their_value_and_names_follow_the_highest(self):
        assert voice_ordinals(["1", "a", "3", "b"]) == {"1": 1, "3": 3, "a": 4, "b": 5}

    def test_only_names(self):
        assert voice_ordinals(["alto", "soprano"]) == {"alto": 1, "soprano": 2}
