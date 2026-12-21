"""Measure identity (docs/conventions.md, Measure Ranges): MeasureIndex and MeasureRef."""

import dataclasses
from types import SimpleNamespace
from xml.etree.ElementTree import Element

import pytest

from sheet_music_mcp_core.measure_index import MeasureIndex, MeasureRef
from sheet_music_mcp_core.measures import MeasureRangeError
from sheet_music_mcp_core.scores import parse_score

from .musicxml_fixtures import SIX_BAR_PARTS, SIX_BARS, note, partwise, timewise


def _measures(*labels, implicit_first=False):
    """Raw ``<measure>`` elements; a label of None leaves out the ``number`` attribute."""
    elements = []
    for position, label in enumerate(labels):
        element = Element("measure")
        if label is not None:
            element.set("number", label)
        if implicit_first and position == 0:
            element.set("implicit", "yes")
        elements.append(element)
    return elements


def _index(*labels, implicit_first=False):
    return MeasureIndex.from_measures(_measures(*labels, implicit_first=implicit_first))


RESTARTING = [str(n) for n in range(1, 7)] + ["1", "2", "3"]


class TestMeasureRef:
    def test_is_immutable(self):
        ref = _index("1")[0]

        with pytest.raises(dataclasses.FrozenInstanceError):
            ref.label = "2"

    def test_fields(self):
        assert _index("12a")[0] == MeasureRef(position=0, label="12a", number=12, implicit=False, bar=12, run=1)


class TestFromMeasures:
    def test_plain_numbers(self):
        index = _index("1", "2", "3")

        assert [ref.position for ref in index] == [0, 1, 2]
        assert [ref.bar for ref in index] == [1, 2, 3]
        assert [ref.run for ref in index] == [1, 1, 1]
        assert len(index) == 3

    def test_non_numeric_labels_keep_their_label_and_take_the_previous_bar(self):
        index = _index("11", "12a", "X1", "13")

        assert [ref.label for ref in index] == ["11", "12a", "X1", "13"]
        assert [ref.number for ref in index] == [11, 12, None, 13]
        assert [ref.bar for ref in index] == [11, 12, 12, 13]
        assert [ref.run for ref in index] == [1, 1, 1, 1]

    def test_pickup_numbered_zero(self):
        index = _index("0", "1", "2")

        assert [ref.bar for ref in index] == [0, 1, 2]
        assert [ref.number for ref in index] == [0, 1, 2]

    def test_implicit_first_measure_is_bar_zero_and_flagged(self):
        index = _index("1", "2", implicit_first=True)

        assert [(ref.number, ref.bar, ref.implicit) for ref in index] == [(1, 0, True), (2, 2, False)]

    def test_missing_number_attribute_does_not_crash(self):
        index = _index(None, "1", None, "2")

        assert [ref.label for ref in index] == ["", "1", "", "2"]
        assert [ref.number for ref in index] == [None, 1, None, 2]
        assert [ref.bar for ref in index] == [0, 1, 1, 2]
        assert [ref.position for ref in index] == [0, 1, 2, 3]

    def test_label_is_stripped(self):
        assert _index(" 8 ")[0].label == "8"

    def test_restart_starts_a_new_run(self):
        index = _index(*RESTARTING)

        assert [ref.run for ref in index] == [1] * 6 + [2] * 3
        assert index.runs == ((1, 6), (1, 3))

    def test_repeated_number_stays_in_its_run(self):
        assert _index("1", "2", "2", "3").runs == ((1, 3),)

    def test_positions_are_stable(self):
        labels = ("0", "X1", None, "12a", "1", "1")

        assert _index(*labels) == _index(*labels)
        assert [ref.position for ref in _index(*labels)] == list(range(6))

    def test_empty(self):
        index = _index()

        assert len(index) == 0
        assert index.runs == ()

    def test_is_immutable(self):
        index = _index("1")

        assert isinstance(index.measures, tuple)
        with pytest.raises(dataclasses.FrozenInstanceError):
            index.measures = ()


class TestFromScore:
    def test_partwise_reads_the_first_part(self):
        score = partwise(
            [("P1", "S", None, [note("C", 4), note("D", 4)]), ("P2", "A", None, [note("C", 4), note("D", 4)])],
            numbers=["5", "6"],
        )

        assert [ref.bar for ref in MeasureIndex.from_score(parse_score(score))] == [5, 6]

    def test_timewise(self):
        root = parse_score(timewise(SIX_BAR_PARTS, numbers=["0", "1", "2", "3", "4", "5"]))

        assert [ref.bar for ref in MeasureIndex.from_score(root)] == [0, 1, 2, 3, 4, 5]

    def test_plain_score(self):
        assert [ref.label for ref in MeasureIndex.from_score(parse_score(SIX_BARS))] == ["1", "2", "3", "4", "5", "6"]


def _m21_measure(number, suffix=None, show_number="DEFAULT"):
    """A duck-typed stand-in for a music21 Measure (the core never imports music21)."""
    measure = SimpleNamespace(number=number, numberSuffix=suffix, showNumber=SimpleNamespace(name=show_number))
    measure.measureNumberWithSuffix = lambda: f"{number}{suffix or ''}"
    return measure


class _M21Part:
    def __init__(self, measures):
        self._measures = measures

    def getElementsByClass(self, name):
        assert name == "Measure"
        return list(self._measures)


class TestFromMusic21:
    def test_part(self):
        part = _M21Part([_m21_measure(0, show_number="NEVER"), _m21_measure(1), _m21_measure(1, "a"), _m21_measure(1)])

        index = MeasureIndex.from_music21(part)

        assert [ref.label for ref in index] == ["0", "1", "1a", "1"]
        assert [ref.bar for ref in index] == [0, 1, 1, 1]
        assert [ref.implicit for ref in index] == [True, False, False, False]

    def test_score_uses_its_first_part(self):
        score = SimpleNamespace(parts=[_M21Part([_m21_measure(3)]), _M21Part([_m21_measure(9)])])

        assert [ref.bar for ref in MeasureIndex.from_music21(score)] == [3]

    def test_restart(self):
        part = _M21Part([_m21_measure(n) for n in (1, 2, 3, 1, 2)])

        assert MeasureIndex.from_music21(part).runs == ((1, 3), (1, 2))


class TestPositions:
    def test_ordinary_range(self):
        assert _index("1", "2", "3", "4").positions(2, 3) == (1, 2)

    def test_restarting_numbers_unambiguous_range(self):
        index = _index(*RESTARTING)

        assert index.positions(4, 5) == (3, 4)
        assert [index[p].label for p in index.positions(4, 5)] == ["4", "5"]

    def test_range_up_to_the_highest_number_in_an_earlier_run(self):
        assert _index(*RESTARTING).positions(5, 6) == (4, 5)

    def test_ambiguous_range_is_invalid_parameter_with_a_hint(self):
        with pytest.raises(MeasureRangeError) as caught:
            _index(*RESTARTING).positions(1, 2)

        payload = caught.value.to_payload()
        assert payload["error_code"] == "INVALID_PARAMETER"
        assert "run 1: 1-6" in payload["hint"]
        assert "run 2: 1-3" in payload["hint"]
        assert "run" in payload["hint"]

    def test_partly_ambiguous_range_is_rejected(self):
        with pytest.raises(MeasureRangeError):
            _index(*RESTARTING).positions(3, 5)

    def test_run_disambiguates(self):
        index = _index(*RESTARTING)

        assert index.positions(1, 2, run=1) == (0, 1)
        assert index.positions(1, 2, run=2) == (6, 7)

    @pytest.mark.parametrize("run", [0, 3, -1, True, "1"])
    def test_unknown_run_is_invalid_parameter(self, run):
        with pytest.raises(MeasureRangeError) as caught:
            _index(*RESTARTING).positions(1, 2, run=run)

        assert caught.value.error_code == "INVALID_PARAMETER"

    def test_range_outside_the_chosen_run(self):
        with pytest.raises(MeasureRangeError):
            _index(*RESTARTING).positions(4, 5, run=2)

    def test_bounds_are_min_and_max_over_all_runs(self):
        with pytest.raises(MeasureRangeError) as caught:
            _index(*RESTARTING).positions(5, 7)

        assert caught.value.hint.startswith("This score has measures 1")
        assert "6" in caught.value.hint

    def test_suffixed_and_non_numeric_bars_belong_to_their_bar(self):
        assert _index("11", "12", "12a", "X1", "13").positions(12, 12) == (1, 2, 3)

    def test_pickup_alone(self):
        assert _index("0", "1", "2").positions(0, 0) == (0,)

    def test_empty_index(self):
        with pytest.raises(MeasureRangeError) as caught:
            _index().positions(1, 1)

        assert caught.value.hint == "This score has no measures."

    def test_never_echoes_labels(self):
        with pytest.raises(MeasureRangeError) as caught:
            _index("Xsecret", "1", "2", "Ysecret", "1").positions(1, 1)

        assert "secret" not in str(caught.value)
        assert "secret" not in caught.value.hint
