"""health_check compares the musical content of its round trip, not only that it parses (P3)."""

from __future__ import annotations

from unittest.mock import patch

from musicxml_abc_mcp import engine


def test_the_smoke_round_trip_passes():
    result = engine.health_check()
    assert result["status"] == "ok", result
    assert result["checks"]["round_trip"] == {"ok": True}


def test_a_round_trip_that_changes_the_notes_is_degraded():
    real = engine.abc_to_musicxml

    def lose_the_accidentals(abc: str, *args, **kwargs):
        return real(abc.replace("^", ""), *args, **kwargs)

    with patch.object(engine, "abc_to_musicxml", side_effect=lose_the_accidentals):
        result = engine.health_check()
    assert result["status"] == "degraded"
    assert result["checks"]["round_trip"]["ok"] is False
    assert "measure 1" in result["checks"]["round_trip"]["error"]


def test_a_round_trip_that_loses_a_tie_is_degraded():
    real = engine.abc_to_musicxml

    with patch.object(engine, "abc_to_musicxml", side_effect=lambda abc, *a, **k: real(abc.replace("-", ""), *a, **k)):
        result = engine.health_check()
    assert result["status"] == "degraded"
