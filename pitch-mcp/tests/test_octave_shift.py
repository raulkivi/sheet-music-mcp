"""A take sung a whole octave away from the part (PIT-9): with octave_shift "auto" (default) the
shift is detected, reported and graded relative to; a fixed shift is honored. Synthesized
harmonic-tone takes through the real pYIN (offline) and the real live YIN."""

import json

import pytest

from pitch_mcp import engine
from pitch_mcp.engine import ProcessingError, ScoreSession, analyze_recording

parse_octave_shift = getattr(engine, "parse_octave_shift", None)
from pitch_mcp.server import call_tool

from . import simulated_singer as singer
from .live_singer import sing
from .score_builder import C_MAJOR_SCALE, melody

SCALE = melody(C_MAJOR_SCALE, bpm=120)


def take(octaves=0, wrong_index=None):
    notes = singer.sung_notes(singer.reference_notes(SCALE))
    for i in range(len(notes)):
        notes = singer.octave_slip(notes, i, octaves) if octaves else notes
    if wrong_index is not None:
        notes = singer.sharpen(notes, wrong_index, cents=60)
    return singer.render(notes)


def offline(tmp_path, audio, **kwargs):
    path = tmp_path / "take.wav"
    singer.write_wav(path, audio)
    return analyze_recording(str(path), SCALE, "Soprano", **kwargs)


class TestOffline:
    def test_a_scale_sung_an_octave_down_is_on_pitch_with_the_shift_reported(self, tmp_path):
        result = offline(tmp_path, take(-1))
        assert [n["status"] for n in result["note_accuracy"]] == ["on_pitch"] * 8
        assert result["octave_shift"] == -1

    def test_a_wrong_note_an_octave_down_is_still_caught(self, tmp_path):
        result = offline(tmp_path, take(-1, wrong_index=3))
        assert result["note_accuracy"][3]["status"] == "sharp"
        assert result["octave_shift"] == -1

    def test_the_sung_frequency_is_reported_as_sung(self, tmp_path):
        result = offline(tmp_path, take(-1))
        assert result["note_accuracy"][0]["sung_hz"] == pytest.approx(130.81, abs=1)
        assert result["note_accuracy"][0]["expected"] == "C4"

    def test_an_in_octave_take_has_no_shift(self, tmp_path):
        assert offline(tmp_path, take())["octave_shift"] == 0

    def test_a_fixed_shift_of_zero_grades_the_octave_as_wrong(self, tmp_path):
        result = offline(tmp_path, take(-1), octave_shift=0)
        assert result["octave_shift"] == 0
        assert all(n["status"] != "on_pitch" for n in result["note_accuracy"])


class TestLive:
    def test_a_scale_sung_an_octave_down_is_on_pitch_with_the_shift_reported(self):
        session = ScoreSession(SCALE, "Soprano")
        sing(session, take(-1))
        assert session.get_position()["octave_shift"] == -1
        result = session.stop()
        assert [n["status"] for n in result["summary"]["notes"]] == ["on_pitch"] * 8
        assert result["summary"]["octave_shift"] == -1

    def test_a_wrong_note_an_octave_down_is_still_caught(self):
        session = ScoreSession(SCALE, "Soprano")
        sing(session, take(-1, wrong_index=3))
        notes = session.stop()["summary"]["notes"]
        assert notes[3]["status"] == "sharp"

    def test_a_fixed_shift_of_zero_does_not_grade_the_octave_on_pitch(self):
        session = ScoreSession(SCALE, "Soprano", octave_shift=0)
        sing(session, take(-1))
        summary = session.stop()["summary"]
        assert summary["octave_shift"] == 0
        assert summary["accuracy_histogram"]["on_pitch"] == 0

    def test_an_in_octave_take_has_no_shift(self):
        session = ScoreSession(SCALE, "Soprano")
        sing(session, take())
        assert session.stop()["summary"]["octave_shift"] == 0


class TestParameter:
    @pytest.mark.parametrize("value, shift", [("auto", None), (None, None), (-1, -1), (0, 0), (1, 1), ("-1", -1)])
    def test_accepted_values(self, value, shift):
        assert parse_octave_shift(value) == shift

    @pytest.mark.parametrize("value", [2, -2, "down", 0.5, True])
    def test_other_values_are_invalid(self, value):
        with pytest.raises(ProcessingError) as exc:
            parse_octave_shift(value)
        assert exc.value.error_code == "INVALID_PARAMETER"

    async def test_the_tools_take_it(self):
        from pitch_mcp.server import list_tools

        tools = {t.name: t for t in await list_tools()}
        for name in ("analyze_recording", "load_score", "start_practice"):
            assert tools[name].input_schema["properties"]["octave_shift"]["default"] == "auto"

    async def test_an_invalid_value_is_refused_by_load_score(self):
        [block] = await call_tool("load_score", {"musicxml": SCALE, "part": "S", "octave_shift": 3})
        assert json.loads(block.text)["error_code"] == "INVALID_PARAMETER"
