"""CMP-1: measures are compared by position, with their printed label kept for display."""

import pytest

from comparer_mcp.engine import ProcessingError, compare

from .xmlbuild import bar, part, score


def _changes(result):
    return [
        (pd.part_name, ndiff.measure_label, ndiff.operation)
        for pd in result.part_diffs
        for md in pd.measure_diffs
        for ndiff in md.note_diffs
        if ndiff.operation != "MATCH"
    ]


def _suffixed(first_bar_pitch: str) -> str:
    return score(
        part(
            "P1",
            "Soprano",
            bar("1", first_bar_pitch, "D4", "E4", "F4", time="4/4"),
            bar("1a", "G4", "A4", "B4", "C5"),
            bar("2", "C5", "B4", "A4", "G4"),
        )
    )


class TestSuffixedNumbers:
    def test_a_change_in_measure_1_is_reported_next_to_measure_1a(self):
        result = compare(_suffixed("C4"), _suffixed("C#4"))

        assert _changes(result) == [("Soprano", "1", "PITCH_CHANGE")]

    def test_every_measure_is_compared(self):
        result = compare(_suffixed("C4"), _suffixed("C4"))

        labels = [md.measure_label for md in result.part_diffs[0].measure_diffs]
        assert labels == ["1", "1a", "2"]
        assert result.summary.total_notes_compared == 12
        assert result.similarity_score == pytest.approx(1.0)

    def test_measure_number_is_the_bar_number_and_label_the_printed_text(self):
        result = compare(_suffixed("C4"), _suffixed("C4"))

        numbers = [md.measure_number for md in result.part_diffs[0].measure_diffs]
        assert numbers == [1, 1, 2]


class TestDuplicateNumbers:
    def test_two_measures_numbered_2_compared_with_itself_reports_all_measures(self):
        xml = score(
            part(
                "P1",
                "Soprano",
                bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                bar("2", "G4", "A4", "B4", "C5"),
                bar("2", "C5", "B4", "A4", "G4"),
            )
        )

        result = compare(xml, xml)

        assert len(result.part_diffs[0].measure_diffs) == 3
        assert result.summary.total_notes_compared == 12
        assert result.summary.total_measures == 3

    def test_a_change_in_the_second_measure_2_is_found(self):
        def doc(pitch):
            return score(
                part(
                    "P1",
                    "Soprano",
                    bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                    bar("2", "G4", "A4", "B4", "C5"),
                    bar("2", pitch, "B4", "A4", "G4"),
                )
            )

        result = compare(doc("C5"), doc("D5"))

        changed = [
            (md.measure_number, ndiff.operation)
            for md in result.part_diffs[0].measure_diffs
            for ndiff in md.note_diffs
            if ndiff.operation != "MATCH"
        ]
        assert changed == [(2, "PITCH_CHANGE")]
        # The second "2" is the third measure: its position tells it from the first.
        assert [md.reference_position for md in result.part_diffs[0].measure_diffs] == [0, 1, 2]


class TestImplicitNumbers:
    def test_unnumbered_measures_are_all_compared(self):
        xml = score(
            part(
                "P1",
                "Soprano",
                bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                bar("X1", "G4", "A4", "B4", "C5"),
                bar("X2", "C5", "B4", "A4", "G4"),
            )
        )

        result = compare(xml, xml)

        assert result.summary.total_notes_compared == 12


class TestMeasuresFilter:
    def _restarting(self, pitch: str) -> str:
        return score(
            part(
                "P1",
                "Soprano",
                bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                bar("2", "G4", "A4", "B4", "C5"),
                bar("1", pitch, "D4", "E4", "F4"),
                bar("2", "G4", "A4", "B4", "C5"),
            )
        )

    def test_a_range_printed_in_two_numbering_runs_is_rejected(self):
        with pytest.raises(ProcessingError) as raised:
            compare(self._restarting("C4"), self._restarting("D4"), {"measures": [1, 2]})

        assert raised.value.error_code == "INVALID_PARAMETER"
        assert "more than one numbering run" in str(raised.value)

    def test_suffixed_measures_are_in_the_range_of_their_bar(self):
        result = compare(_suffixed("C4"), _suffixed("D4"), {"measures": [1, 1]})

        assert [md.measure_label for md in result.part_diffs[0].measure_diffs] == ["1", "1a"]
        assert _changes(result) == [("Soprano", "1", "PITCH_CHANGE")]


class TestReportLabels:
    def test_a_missing_suffixed_measure_is_named_by_its_printed_number(self):
        from comparer_mcp.report import generate_report

        reference = _suffixed("C4")
        target = score(
            part(
                "P1",
                "Soprano",
                bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                bar("1a", "G4", "A4", "B4", "C5"),
            )
        )

        report = generate_report(compare(reference, target))

        assert "measure 2 missing from target" in report

    def test_changes_are_named_by_the_printed_number(self):
        from comparer_mcp.report import generate_report

        reference = _suffixed("C4")
        target = score(
            part(
                "P1",
                "Soprano",
                bar("1", "C4", "D4", "E4", "F4", time="4/4"),
                bar("1a", "G4", "A4", "B4", "D5"),
                bar("2", "C5", "B4", "A4", "G4"),
            )
        )

        report = generate_report(compare(reference, target))

        assert "measure 1a" in report
