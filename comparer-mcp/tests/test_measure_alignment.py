"""CMP-3: measures are aligned by content, so one inserted or deleted bar is one change."""

import pytest

from comparer_mcp.engine import compare
from comparer_mcp.measure_aligner import MeasurePair, align_parts, align_sequence

from .xmlbuild import bar, measure, n, part, score

TUNE = [
    ("C4", "D4", "E4", "F4"),
    ("G4", "A4", "B4", "C5"),
    ("C5", "B4", "A4", "G4"),
    ("F4", "E4", "D4", "C4"),
    ("E4", "E4", "G4", "G4"),
]
NEW_BAR = ("A4", "A4", "A4", "A4")


def _part(name, bars, part_id="P1", first_label=1):
    measures = [bar(str(first_label + i), *pitches, **({"time": "4/4"} if i == 0 else {}))
                for i, pitches in enumerate(bars)]
    return part(part_id, name, *measures)


def _changes(result):
    return [
        (pd.part_name, ndiff.measure_label, ndiff.operation)
        for pd in result.part_diffs
        for md in pd.measure_diffs
        for ndiff in md.note_diffs
        if ndiff.operation != "MATCH"
    ]


class TestInsertedBar:
    def test_one_inserted_bar_is_one_measure_added_and_no_note_change(self):
        reference = score(_part("Soprano", TUNE))
        target = score(_part("Soprano", TUNE[:2] + [NEW_BAR] + TUNE[2:]))

        result = compare(reference, target)

        assert _changes(result) == []
        assert result.summary.measures_extra == 1
        assert result.summary.measures_missing == 0
        (part_diff,) = result.part_diffs
        assert part_diff.measures_extra == [3]

    def test_the_reverse_is_one_measure_missing(self):
        reference = score(_part("Soprano", TUNE[:2] + [NEW_BAR] + TUNE[2:]))
        target = score(_part("Soprano", TUNE))

        result = compare(reference, target)

        assert _changes(result) == []
        assert result.summary.measures_missing == 1
        assert result.part_diffs[0].measures_missing == [3]

    def test_bars_after_the_insertion_are_paired_with_their_target_numbers(self):
        reference = score(_part("Soprano", TUNE))
        target = score(_part("Soprano", TUNE[:2] + [NEW_BAR] + TUNE[2:]))

        result = compare(reference, target)

        pairs = [(md.measure_label, md.target_measure_label) for md in result.part_diffs[0].measure_diffs]
        assert pairs == [("1", "1"), ("2", "2"), ("3", "4"), ("4", "5"), ("5", "6")]

    def test_a_changed_bar_next_to_an_insertion_is_a_change_not_a_shift(self):
        changed = list(TUNE)
        changed[2] = ("C5", "B4", "A4", "F4")
        reference = score(_part("Soprano", TUNE))
        target = score(_part("Soprano", TUNE[:2] + [NEW_BAR] + changed[2:]))

        result = compare(reference, target)

        assert _changes(result) == [("Soprano", "3", "PITCH_CHANGE")]
        assert result.part_diffs[0].measures_extra == [3]

    def test_every_part_places_the_insertion_at_the_same_bar(self):
        rests = [(None, None, None, None)] * len(TUNE)
        reference = score(_part("Soprano", TUNE), _part("Bass", rests, "P2"))
        target = score(
            _part("Soprano", TUNE[:2] + [NEW_BAR] + TUNE[2:]),
            _part("Bass", rests + [(None, None, None, None)], "P2"),
        )

        result = compare(reference, target)

        assert [pd.measures_extra for pd in result.part_diffs] == [[3], [3]]

    def test_a_part_with_its_own_dropped_bar_is_aligned_on_its_own(self):
        """OMR output often loses a bar in one part only; that part must not shift the others."""
        alto = [("E4", "F4", "G4", "A4"), ("B4", "C5", "D5", "E5"), ("D5", "C5", "B4", "A4"),
                ("G4", "F4", "E4", "D4"), ("C4", "C4", "C4", "C4")]
        reference = score(_part("Soprano", TUNE), _part("Alto", alto, "P2"))
        target = score(_part("Soprano", TUNE), _part("Alto", alto[:1] + alto[2:], "P2"))

        result = compare(reference, target)

        assert _changes(result) == []
        assert [pd.measures_missing for pd in result.part_diffs] == [[], [2]]


class TestPickup:
    def test_pickup_0_against_pickup_1_scores_one(self):
        def bars(first):
            return [bar(str(first + i), *p, **({"time": "4/4"} if i == 0 else {})) for i, p in enumerate(TUNE)]

        pickup = measure("0", n("G3"), implicit=True, time="1/4")
        reference = score(part("P1", "Soprano", pickup, *bars(1)))
        renumbered = measure("1", n("G3"), time="1/4")
        target = score(part("P1", "Soprano", renumbered, *bars(2)))

        result = compare(reference, target)

        assert result.similarity_score == pytest.approx(1.0)
        assert _changes(result) == []
        assert result.summary.measures_missing == result.summary.measures_extra == 0


class TestAlignSequence:
    def test_equal_sequences_pair_diagonally(self):
        assert align_sequence(3, 3, lambda i, j: 0.0 if i == j else 1.0) == [
            MeasurePair(0, 0), MeasurePair(1, 1), MeasurePair(2, 2)
        ]

    def test_empty_sides(self):
        assert align_sequence(0, 2, lambda i, j: 0.0) == [MeasurePair(None, 0), MeasurePair(None, 1)]
        assert align_sequence(1, 0, lambda i, j: 0.0) == [MeasurePair(0, None)]

    def test_align_parts_with_no_parts(self):
        assert align_parts([]) == []


class TestBand:
    def test_a_long_sequence_with_inserted_bars_aligns_as_without_a_band(self):
        reference = list(range(200))
        target = reference[:50] + [-1, -2, -3] + reference[50:]

        def cost(i, j):
            return 0.0 if reference[i] == target[j] else 1.0

        banded = align_sequence(len(reference), len(target), cost)
        assert banded == align_sequence(len(reference), len(target), cost, band=None)
        assert [pair for pair in banded if pair.reference is None] == [
            MeasurePair(None, 50), MeasurePair(None, 51), MeasurePair(None, 52)
        ]


class TestBeats:
    def test_beats_match_music21_on_every_fixture(self):
        from pathlib import Path

        from music21 import converter

        from comparer_mcp.beats import BeatClock, time_signatures_in_force
        from comparer_mcp.measure_comparator import measure_events

        fixtures = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
        checked = 0
        for path in sorted(fixtures.glob("satb*.musicxml")):
            for part_stream in converter.parse(str(path)).parts:
                measures = list(part_stream.getElementsByClass("Measure"))
                for measure_stream, meter in zip(measures, time_signatures_in_force(measures)):
                    clock = BeatClock(measure_stream, meter)
                    for events in measure_events(measure_stream).values():
                        for event in events:
                            assert clock.beat(event.offset) == pytest.approx(float(event.first.beat))
                            checked += 1
        assert checked > 1000

    def test_no_time_signature_counts_quarter_beats(self):
        from comparer_mcp.beats import beat_at

        assert beat_at(None, 1.5) == 2.5
