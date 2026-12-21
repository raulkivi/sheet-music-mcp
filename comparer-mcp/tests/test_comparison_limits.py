"""One comparison has a time limit, and never allocates an alignment table of any size."""

import json
import logging

import pytest

from comparer_mcp import engine, measure_aligner, note_aligner
from comparer_mcp.deadline import DEFAULT_MAX_SECONDS, MAX_SECONDS_ENV, Deadline, max_seconds
from comparer_mcp.engine import ProcessingError, compare, compare_with_annotations
from comparer_mcp.measure_aligner import MeasureContent, align_parts
from comparer_mcp.note_aligner import align_notes
from comparer_mcp.server import call_tool_result

from .xmlbuild import bar, n, measure, part, score

ONE = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4"), bar("2", "G4", "A4", "B4", "C5")))
OTHER = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "G4", time="4/4"), bar("2", "G4", "A4", "B4", "D5")))


class Clock:
    """Moves on one second each time it is read."""

    def __init__(self):
        self.now = 0.0

    def __call__(self) -> float:
        self.now += 1.0
        return self.now


class Expired(Exception):
    pass


def after(calls: int):
    """A check that raises once it has been made ``calls`` times."""
    made = 0

    def check():
        nonlocal made
        made += 1
        if made > calls:
            raise Expired

    return check


class TestDeadline:
    def test_passes_until_the_time_is_up(self):
        deadline = Deadline(2, clock=Clock())  # started at 1

        deadline.check()  # 2
        deadline.check()  # 3
        with pytest.raises(ProcessingError) as error:
            deadline.check()  # 4

        assert error.value.error_code == "PROCESSING_FAILED"
        assert "2 seconds" in str(error.value)
        assert MAX_SECONDS_ENV in error.value.hint

    @pytest.mark.parametrize(("raw", "seconds"), [("", DEFAULT_MAX_SECONDS), ("45", 45), ("0.5", 0.5)])
    def test_reads_the_limit_from_the_environment(self, raw, seconds):
        assert max_seconds({MAX_SECONDS_ENV: raw}) == seconds

    @pytest.mark.parametrize("raw", ["soon", "0", "-3", "nan", "inf"])
    def test_an_unusable_limit_falls_back_with_a_warning(self, raw, caplog):
        with caplog.at_level(logging.WARNING):
            assert max_seconds({MAX_SECONDS_ENV: raw}) == DEFAULT_MAX_SECONDS

        assert MAX_SECONDS_ENV in caplog.text


class TestTimeLimit:
    @pytest.mark.parametrize("run", [compare, compare_with_annotations])
    def test_a_comparison_out_of_time_is_an_error(self, run, monkeypatch):
        monkeypatch.setenv(MAX_SECONDS_ENV, "0.000001")

        with pytest.raises(ProcessingError) as error:
            run(ONE, OTHER)

        assert error.value.error_code == "PROCESSING_FAILED"

    async def test_the_tool_returns_the_error_envelope(self, monkeypatch):
        monkeypatch.setenv(MAX_SECONDS_ENV, "0.000001")

        result = await call_tool_result("compare_scores", {"reference_xml": ONE, "target_xml": OTHER})

        assert result.is_error
        assert json.loads(result.content[0].text)["error_code"] == "PROCESSING_FAILED"

    def test_aligning_notes_stops_when_the_time_is_up(self):
        with pytest.raises(Expired):
            align_notes(_notes(20), _notes(20), check=after(3))

    def test_aligning_measures_stops_when_the_time_is_up(self):
        reference = [MeasureContent((i,)) for i in range(20)]
        target = [MeasureContent((-i,)) for i in range(20)]

        with pytest.raises(Expired):
            align_parts([(reference, target)], check=after(3))

    def test_the_bars_of_a_part_are_compared_under_the_limit(self):
        reference, target = (engine._parse_score_from_string(xml) for xml in (ONE, OTHER))
        checks = []

        engine._compare_scores(reference, target, check=lambda: checks.append(1))

        assert len(checks) > 8  # at least every note row of both bars


def _notes(count: int) -> list:
    from music21 import note

    return [note.Note("C4") for _ in range(count)]


class TestTableSize:
    """The tables are allocated before their loops run, so time alone does not bound them."""

    def test_too_many_notes_in_one_bar_are_refused(self, monkeypatch):
        monkeypatch.setattr(note_aligner, "MAX_CELLS", 99)
        ten = score(part("P1", "Soprano", measure("1", *(n("C4") for _ in range(10)), time="4/4")))

        with pytest.raises(ProcessingError) as error:
            compare(ten, ten)

        assert error.value.error_code == "INVALID_INPUT"
        assert "bar" in str(error.value)

    def test_too_many_bars_are_refused(self, monkeypatch):
        monkeypatch.setattr(measure_aligner, "MAX_CELLS", 3)

        with pytest.raises(ProcessingError) as error:
            compare(ONE, OTHER)

        assert error.value.error_code == "INVALID_INPUT"


REPEATED = """<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>S</part-name></score-part>
</part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions>
<time><beats>4</beats><beat-type>4</beat-type></time></attributes>
<barline location="left"><repeat direction="forward"/></barline>
<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
<barline location="right"><repeat direction="backward" times="1000000"/></barline></measure></part></score-partwise>"""


class TestRepeatExpansion:
    def test_a_score_that_plays_for_ever_is_refused(self):
        with pytest.raises(ProcessingError) as error:
            compare(REPEATED, REPEATED, {"expand_repeats": True})

        assert error.value.error_code == "INVALID_INPUT"
        assert "repeats" in str(error.value)

    def test_it_is_compared_as_written_without_the_option(self):
        assert compare(REPEATED, REPEATED).similarity_score == 1.0


class TestScoreChecksAtTheTool:
    """The core's size and entity checks hold for both scores of the tool."""

    @pytest.mark.parametrize("bad", ["reference_xml", "target_xml"])
    async def test_a_score_over_the_size_limit_is_refused(self, bad, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_MAX_SCORE_BYTES", str(len(ONE) + 10))
        arguments = {"reference_xml": ONE, "target_xml": ONE, bad: ONE + " " * 100}

        result = await call_tool_result("compare_scores", arguments)

        assert json.loads(result.content[0].text)["error_code"] == "FILE_TOO_LARGE"

    @pytest.mark.parametrize("bad", ["reference_xml", "target_xml"])
    async def test_a_score_that_declares_entities_is_refused(self, bad):
        entity = '<!DOCTYPE score-partwise [<!ENTITY a "aaaa">]>' + ONE[ONE.index("<score-partwise"):]
        result = await call_tool_result("compare_scores", {"reference_xml": ONE, "target_xml": ONE, bad: entity})

        assert json.loads(result.content[0].text)["error_code"] == "INVALID_INPUT"
