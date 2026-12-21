"""Note times follow the metronome mark's beat unit (PIT-5): tempo is in quarter notes per
minute, read through the core tempo map (sheet_music_mcp_core.tempos)."""

from pathlib import Path

import pytest

from pitch_mcp.engine import ScoreSession
from pitch_mcp.utils import extract_nominal_tempo_bpm, extract_part_notes

from .score_builder import melody

SCORES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"


def gaps(score):
    notes = extract_part_notes(score, "Soprano")[1]
    return [round(b["start_sec"] - a["start_sec"], 3) for a, b in zip(notes, notes[1:])]


def test_eighths_in_six_eight_at_dotted_quarter_60_are_a_third_of_a_second_apart():
    score = melody(["C4", "D4", "E4", "F4"], beat_unit="eighth", beats=6, beat_type=8, bpm=60)
    score = score.replace("<beat-unit>eighth</beat-unit>", "<beat-unit>quarter</beat-unit><beat-unit-dot/>")
    assert gaps(score) == [0.333, 0.333, 0.333]
    assert extract_nominal_tempo_bpm(score) == pytest.approx(90)


def test_half_note_60_gives_quarters_half_a_second_apart():
    score = melody(["C4", "D4", "E4"], bpm=60).replace("<beat-unit>quarter</beat-unit>", "<beat-unit>half</beat-unit>")
    assert gaps(score) == [0.5, 0.5]
    assert extract_nominal_tempo_bpm(score) == pytest.approx(120)


def test_the_six_eight_fixture_runs_at_its_dotted_quarter_tempo():
    score = (SCORES / "satb05_bb_major_68_dotted_tempo.musicxml").read_text()
    session = ScoreSession(score, "Soprano")
    assert session.tempo_bpm == pytest.approx(90)  # dotted quarter = 60
    notes = extract_part_notes(score, "Soprano")[1]
    # One 6/8 bar is two dotted quarters: 3 quarter lengths at the quarter tempo.
    bar_two = next(n for n in notes if n["measure"] == 2)
    assert bar_two["start_sec"] == pytest.approx(3 * 60 / session.tempo_bpm, abs=1e-3)
