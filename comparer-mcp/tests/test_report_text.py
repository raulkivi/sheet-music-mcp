"""CMP-10: the report and the note differences say what changed, with sign and plurals right."""

from comparer_mcp.engine import compare
from comparer_mcp.report import generate_report

from .xmlbuild import measure, n, part, score

SCALE = ["C4", "D4", "E4", "F4", "G4", "A4", "B4", "C5"]


def _eighths(pitches) -> str:
    return score(part("P1", "Soprano", measure("1", *(n(p, 0.5) for p in pitches), time="4/4")))


def _quarters(*notes) -> str:
    return score(part("P1", "Soprano", measure("1", *notes, time="4/4")))


def _diffs(result):
    return [ndiff for pd in result.part_diffs for md in pd.measure_diffs for ndiff in md.note_diffs if ndiff.operation != "MATCH"]


class TestTransposition:
    def test_alternating_down_2_and_up_2_is_not_a_transposition(self):
        moved = ["A#3", "E4", "D4", "G4", "F4", "B4", "A4", "D5"]

        result = compare(_eighths(SCALE), _eighths(moved))

        assert [ndiff.interval_error for ndiff in _diffs(result)] == [-2, 2, -2, 2, -2, 2, -2, 2]
        report = generate_report(result)
        assert "transposed" not in report
        assert "8 pitch changes in measure 1" in report

    def test_one_changed_note_is_not_called_transposed(self):
        moved = list(SCALE)
        moved[3] = "G4"

        report = generate_report(compare(_eighths(SCALE), _eighths(moved)))

        assert "transposed" not in report
        assert "1 pitch change in measure 1" in report

    def test_the_interval_keeps_its_sign(self):
        down = ["A#3", "C4", "D4", "D#4", "F4", "G4", "A4", "A#4"]

        result = compare(_eighths(SCALE), _eighths(down))

        assert {ndiff.interval_error for ndiff in _diffs(result)} == {-2}
        assert "transposed down 2 semitones in measure 1" in generate_report(result)

    def test_up_is_named(self):
        up = ["D4", "E4", "F#4", "G4", "A4", "B4", "C#5", "D5"]

        assert "transposed up 2 semitones in measure 1" in generate_report(compare(_eighths(SCALE), _eighths(up)))


class TestRests:
    def test_a_note_replaced_by_a_rest_is_a_rest_change(self):
        result = compare(_quarters(n("C4"), n("D4"), n("E4"), n("F4")), _quarters(n("C4"), n(None), n("E4"), n("F4")))

        (change,) = _diffs(result)
        assert change.operation == "REST_CHANGE"
        assert change.interval_error is None
        report = generate_report(result)
        assert "1 note replaced by a rest in measure 1" in report
        assert "pitch change" not in report

    def test_a_rest_replaced_by_a_note_is_named_the_other_way(self):
        result = compare(_quarters(n("C4"), n(None), n("E4"), n("F4")), _quarters(n("C4"), n("D4"), n("E4"), n("F4")))

        assert "1 rest replaced by a note in measure 1" in generate_report(result)


class TestChords:
    def test_a_changed_upper_chord_note_has_no_single_interval(self):
        reference = _quarters(n("C4", 4.0), n("E4", 4.0, chord=True), n("G4", 4.0, chord=True))
        target = _quarters(n("C4", 4.0), n("E4", 4.0, chord=True), n("A4", 4.0, chord=True))

        (change,) = _diffs(compare(reference, target))

        assert change.operation == "PITCH_CHANGE"
        assert change.interval_error is None

    def test_a_chord_moved_as_a_whole_has_its_interval(self):
        reference = _quarters(n("C4", 4.0), n("E4", 4.0, chord=True), n("G4", 4.0, chord=True))
        target = _quarters(n("D4", 4.0), n("F#4", 4.0, chord=True), n("A4", 4.0, chord=True))

        (change,) = _diffs(compare(reference, target))

        assert change.interval_error == 2


class TestPlurals:
    def test_two_deleted_notes_read_notes_removed(self):
        reference = _quarters(n("C4"), n("D4"), n("E4"), n("F4"))
        target = _quarters(n("C4"), n("D4"))

        report = generate_report(compare(reference, target))

        assert "2 notes removed in measure 1" in report
        assert "removeds" not in report

    def test_two_added_notes_read_notes_added(self):
        report = generate_report(compare(_quarters(n("C4"), n("D4")), _quarters(n("C4"), n("D4"), n("E4"), n("F4"))))

        assert "2 notes added in measure 1" in report

    def test_attribute_changes_are_named(self):
        reference = _quarters(n("C4", lyric="la"), n("D4", lyric="la"), n("E4"), n("F4"))
        target = _quarters(n("C4", lyric="lo"), n("D4", lyric="lo"), n("E4"), n("F4"))

        assert "2 lyric changes in measure 1" in generate_report(compare(reference, target))
