"""Offline grading when the singer's timing differs from the score (PIT-1).

Real takes start after a lead-in, breathe, and drift in tempo. Each case renders a perfectly
pitched harmonic-tone take with numpy (tests/simulated_singer.py), writes a 16-bit WAV and runs
the real ``analyze_recording`` (pYIN, DTW): correct singing must be graded correct, and wrong
singing still wrong.
"""

from dataclasses import replace

import pytest

from pitch_mcp.engine import analyze_recording

from . import simulated_singer as singer
from .score_builder import C_MAJOR_SCALE, melody

SCALE = melody(C_MAJOR_SCALE + C_MAJOR_SCALE[-2::-1], bpm=120)  # up and down: 15 notes


def take(notes, *, tempo=1.0, lead_in=0.0, breath_after=None, breath=0.0):
    """The notes sung at ``tempo`` times the written speed, after ``lead_in`` seconds of
    silence, with ``breath`` seconds of silence after note ``breath_after``."""
    out = []
    for i, n in enumerate(notes):
        shift = lead_in + (breath if breath_after is not None and i > breath_after else 0.0)
        out.append(replace(n, start_sec=n.start_sec / tempo + shift, end_sec=n.end_sec / tempo + shift))
    return out


def grade(tmp_path, notes, score=SCALE):
    path = tmp_path / "take.wav"
    singer.write_wav(path, singer.render(notes))
    return analyze_recording(str(path), score, "Soprano")


def statuses(result):
    return [n["status"] for n in result["note_accuracy"]]


@pytest.fixture(scope="module")
def perfect():
    return singer.sung_notes(singer.reference_notes(SCALE))


CASES = {
    "one_second_lead_in": dict(lead_in=1.0),
    "one_second_breath": dict(breath_after=6, breath=1.0),
    "80_percent_tempo": dict(tempo=0.8),
    "120_percent_tempo": dict(tempo=1.2),
    "lead_in_and_slow": dict(lead_in=1.0, tempo=0.8),
}


@pytest.mark.parametrize("case", CASES, ids=list(CASES))
def test_correct_singing_off_the_written_timing_is_on_pitch(tmp_path, perfect, case):
    result = grade(tmp_path, take(perfect, **CASES[case]))
    assert statuses(result) == ["on_pitch"] * 15, statuses(result)


@pytest.mark.parametrize("case", CASES, ids=list(CASES))
def test_a_wrong_note_is_still_caught_off_the_written_timing(tmp_path, perfect, case):
    wrong = singer.sharpen(perfect, 4, cents=100)  # G4 sung as G#4
    result = grade(tmp_path, take(wrong, **CASES[case]))
    assert result["note_accuracy"][4]["status"] == "sharp"
    assert result["note_accuracy"][4]["accuracy_cents"] == pytest.approx(100, abs=10)
    assert [s for i, s in enumerate(statuses(result)) if i != 4] == ["on_pitch"] * 14


def test_a_take_that_stops_early_leaves_the_rest_no_signal(tmp_path, perfect):
    result = grade(tmp_path, perfect[:8])
    assert statuses(result) == ["on_pitch"] * 8 + ["no_signal"] * 7


def test_a_note_sung_wrong_in_its_own_time_is_graded_not_dropped(tmp_path, perfect):
    # E4 (note 2) sung as G4, a later note of the scale: it is graded sharp, never no_signal,
    # and F4 keeps its own grade.
    notes = singer.sharpen(perfect, 2, cents=300)
    result = grade(tmp_path, take(notes, lead_in=1.0))
    assert result["note_accuracy"][2]["status"] == "sharp"
    assert result["note_accuracy"][2]["accuracy_cents"] == pytest.approx(300, abs=10)
    assert result["note_accuracy"][3]["status"] == "on_pitch"
