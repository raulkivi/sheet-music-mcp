"""CMP-4: key and time signature changes are compared at the change points of both scores."""

from music21 import key, meter

from comparer_mcp.engine import compare
from comparer_mcp.measure_comparator import compare_key_signatures, compare_time_signatures

from .test_measure_comparator import _measure, _part_with_measures
from .xmlbuild import bar, part, score

BARS = [("C4", "D4", "E4", "F4"), ("G4", "A4", "B4", "C5"), ("C5", "B4", "A4", "G4"), ("F4", "E4", "D4", "C4")]


def _doc(change_at_3: bool) -> str:
    measures = []
    for i, pitches in enumerate(BARS, start=1):
        attributes = {}
        if i == 1:
            attributes = {"key": 0, "time": "4/4"}
        elif i == 3 and change_at_3:
            attributes = {"key": 2, "time": "3/4"}
        if i == 3 and change_at_3:
            pitches = pitches[:3]
        measures.append(bar(str(i), *pitches, **attributes))
    return score(part("P1", "Soprano", *measures))


class TestTargetOnlyChanges:
    def test_a_key_and_meter_change_only_in_the_target_is_reported(self):
        result = compare(_doc(False), _doc(True))

        (part_diff,) = result.part_diffs
        assert [(d.measure_number, d.reference_value, d.target_value) for d in part_diff.key_sig_diffs] == [
            (3, "0 sharps", "2 sharps")
        ]
        assert [(d.measure_number, d.reference_value, d.target_value) for d in part_diff.time_sig_diffs] == [
            (3, "4/4", "3/4")
        ]

    def test_both_directions_report_the_same_change(self):
        forward = compare(_doc(False), _doc(True)).part_diffs[0]
        backward = compare(_doc(True), _doc(False)).part_diffs[0]

        assert [(d.measure_number, d.target_value, d.reference_value) for d in forward.key_sig_diffs] == [
            (d.measure_number, d.reference_value, d.target_value) for d in backward.key_sig_diffs
        ]
        assert len(forward.time_sig_diffs) == len(backward.time_sig_diffs) == 1


class TestPartLevel:
    def test_target_change_mid_piece_is_reported_at_its_measure(self):
        ref = _part_with_measures(_measure(1, [key.Key("C")]), _measure(2, []), _measure(3, []))
        tgt = _part_with_measures(_measure(1, [key.Key("C")]), _measure(2, []), _measure(3, [key.Key("D")]))

        diffs = compare_key_signatures(ref, tgt)

        assert [(d.measure_number, d.reference_value, d.target_value) for d in diffs] == [(3, "C major", "D major")]

    def test_reference_without_a_signature_reports_none_on_its_side(self):
        ref = _part_with_measures(_measure(1, []))
        tgt = _part_with_measures(_measure(1, [meter.TimeSignature("3/4")]))

        diffs = compare_time_signatures(ref, tgt)

        assert [(d.reference_value, d.target_value) for d in diffs] == [(None, "3/4")]

    def test_a_change_back_reported_once_per_change_point(self):
        ref = _part_with_measures(
            _measure(1, [meter.TimeSignature("4/4")]), _measure(2, []), _measure(3, []))
        tgt = _part_with_measures(
            _measure(1, [meter.TimeSignature("4/4")]),
            _measure(2, [meter.TimeSignature("3/4")]),
            _measure(3, [meter.TimeSignature("4/4")]),
        )

        diffs = compare_time_signatures(ref, tgt)

        assert [(d.measure_number, d.reference_value, d.target_value) for d in diffs] == [(2, "4/4", "3/4")]


class TestKeyMode:
    """CMP-6: a key with a mode equals the same key signature written without one."""

    def test_one_sharp_major_against_one_sharp_without_mode_is_no_difference(self):
        ref = _part_with_measures(_measure(1, [key.Key("G")]))
        tgt = _part_with_measures(_measure(1, [key.KeySignature(1)]))

        assert compare_key_signatures(ref, tgt) == []
        assert compare_key_signatures(tgt, ref) == []

    def test_same_sharps_with_different_modes_differ(self):
        ref = _part_with_measures(_measure(1, [key.Key("G")]))
        tgt = _part_with_measures(_measure(1, [key.Key("e")]))

        diffs = compare_key_signatures(ref, tgt)

        assert [(d.reference_value, d.target_value) for d in diffs] == [("G major", "e minor")]

    def test_different_sharps_differ_even_without_modes(self):
        ref = _part_with_measures(_measure(1, [key.Key("G")]))
        tgt = _part_with_measures(_measure(1, [key.KeySignature(2)]))

        assert len(compare_key_signatures(ref, tgt)) == 1

    def test_engine_mode_in_one_score_only_is_no_difference(self):
        def doc(mode):
            return score(part("P1", "Soprano", bar("1", "G4", "A4", "B4", "C5", key=1, mode=mode, time="4/4")))

        result = compare(doc("major"), doc(None))

        assert result.part_diffs[0].key_sig_diffs == []
        assert result.summary.key_signature_diffs == 0
