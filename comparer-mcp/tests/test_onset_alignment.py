"""CMP-8: note alignment takes onsets into account."""

from comparer_mcp.engine import compare
from comparer_mcp.report import generate_report

from .xmlbuild import measure, n, part, score

SCALE = ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]
UP_A_SECOND = ["D4", "E4", "F#4", "G4", "A4", "B4", "C#5", "D5"]


def _eighths(pitches) -> str:
    return score(part("P1", "Soprano", measure("1", *(n(p, 0.5) for p in pitches), time="4/4")))


def _ops(result):
    return [ndiff for pd in result.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs]


class TestTransposedMelody:
    def test_a_melody_up_a_major_second_is_eight_pitch_changes_of_two(self):
        result = compare(_eighths(SCALE), _eighths(UP_A_SECOND))

        ops = _ops(result)
        assert [ndiff.operation for ndiff in ops] == ["PITCH_CHANGE"] * 8
        assert [ndiff.target.midi - ndiff.reference.midi for ndiff in ops] == [2] * 8
        assert "transposed" in generate_report(result) and "2 semitones" in generate_report(result)

    def test_pairs_keep_their_beats(self):
        ops = _ops(compare(_eighths(SCALE), _eighths(UP_A_SECOND)))

        assert [ndiff.beat for ndiff in ops] == [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5]


class TestSplitNote:
    def test_a_half_note_split_in_two_quarters_keeps_later_notes_matched(self):
        reference = score(part("P1", "Soprano", measure("1", n("C4", 2.0), n("E4"), n("F4"), time="4/4")))
        target = score(part("P1", "Soprano", measure("1", n("C4"), n("D4"), n("E4"), n("F4"), time="4/4")))

        ops = [(ndiff.operation, ndiff.beat) for ndiff in _ops(compare(reference, target))]

        assert ops == [("DURATION_CHANGE", 1.0), ("INSERTION", 2.0), ("MATCH", 3.0), ("MATCH", 4.0)]
