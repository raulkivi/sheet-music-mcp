"""Open sessions and repeat expansion are bounded (security follow-up)."""

import logging

import pytest

from pitch_mcp import engine
from pitch_mcp.engine import MAX_SESSIONS, ProcessingError, ScoreSession, SessionRegistry, load_score, stop_monitoring
from pitch_mcp.utils import extract_part_notes

from .test_engine import MINIMAL_MUSICXML


@pytest.fixture
def registry(monkeypatch):
    registry = SessionRegistry(idle_minutes=0, max_sessions=2)
    monkeypatch.setattr(engine, "_registry", registry)
    return registry


def test_a_session_over_the_limit_is_refused_and_the_open_ones_stay(registry):
    opened = [load_score(MINIMAL_MUSICXML, "Soprano")["session_id"] for _ in range(2)]

    with pytest.raises(ProcessingError) as error:
        load_score(MINIMAL_MUSICXML, "Soprano")

    assert error.value.error_code == "PROCESSING_FAILED"
    assert "limit 2" in str(error.value)
    assert "stop_monitoring" in error.value.hint
    assert [row["session_id"] for row in registry.list()] == opened


def test_the_score_is_not_read_when_there_is_no_room(registry, monkeypatch):
    for _ in range(2):
        load_score(MINIMAL_MUSICXML, "Soprano")

    def fail(*args):
        raise AssertionError("the score was read")

    monkeypatch.setattr(engine, "ScoreSession", fail)

    with pytest.raises(ProcessingError):
        load_score(MINIMAL_MUSICXML, "Soprano")


def test_a_stopped_session_makes_room(registry):
    first = load_score(MINIMAL_MUSICXML, "Soprano")["session_id"]
    load_score(MINIMAL_MUSICXML, "Soprano")
    stop_monitoring(first)

    assert load_score(MINIMAL_MUSICXML, "Soprano")["session_id"]


def test_adding_checks_the_limit_itself():
    """Two loads can both find room before either adds its session."""
    registry = SessionRegistry(max_sessions=1)
    registry.add(ScoreSession(MINIMAL_MUSICXML, "Soprano"))

    with pytest.raises(ProcessingError):
        registry.add(ScoreSession(MINIMAL_MUSICXML, "Soprano"))


def test_the_default_limit():
    assert SessionRegistry().max_sessions == MAX_SESSIONS == 32


def test_a_score_whose_repeats_play_for_ever_is_used_as_written(caplog):
    """The same fallback as for repeats music21 cannot resolve: graded against the printed bars."""
    bar = (
        '<measure number="{0}"><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration>'
        '</note><barline location="right"><repeat direction="backward"/></barline></measure>'
    )
    score = (
        '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Soprano</part-name></score-part>'
        '</part-list><part id="P1">' + "".join(bar.format(i) for i in range(1, 41)) + "</part></score-partwise>"
    )

    with caplog.at_level(logging.WARNING):
        notes = extract_part_notes(score, "Soprano")[1]

    assert len(notes) == 40
    assert "repeats" in caplog.text
