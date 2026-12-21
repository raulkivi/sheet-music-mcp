"""tempo_bpm is a positive tempo in a sane range (PIT-12)."""

import json

import pytest

from pitch_mcp import engine
from pitch_mcp.engine import MAX_TEMPO_BPM, MIN_TEMPO_BPM, ProcessingError, ScoreSession, SessionRegistry
from pitch_mcp.server import call_tool, list_tools

from .live_singer import MemorySource
from .test_engine import FOUR_NOTE_MUSICXML
from .test_session_timeout import FakeClock

BAD = [-60, 0, MIN_TEMPO_BPM - 1, MAX_TEMPO_BPM + 1, True, "fast"]


@pytest.fixture
def registry(monkeypatch):
    registry = SessionRegistry(idle_minutes=10, clock=FakeClock())
    monkeypatch.setattr(engine, "_registry", registry)
    monkeypatch.setattr(engine, "_ensure_reaper", lambda: None)
    monkeypatch.setattr(engine, "server_mic_source", MemorySource)
    return registry


@pytest.mark.parametrize("tempo", BAD)
def test_the_engine_refuses_a_bad_tempo_and_opens_nothing(registry, tempo):
    sid = engine.load_score(FOUR_NOTE_MUSICXML, "Soprano")["session_id"]
    with pytest.raises(ProcessingError) as exc:
        engine.start_monitoring(sid, tempo)
    assert exc.value.error_code == "INVALID_PARAMETER"
    assert not registry.get(sid).is_monitoring


@pytest.mark.parametrize("tempo", [-60, 0])
async def test_start_monitoring_returns_invalid_parameter(registry, tempo):
    sid = engine.load_score(FOUR_NOTE_MUSICXML, "Soprano")["session_id"]
    [block] = await call_tool("start_monitoring", {"session_id": sid, "tempo_bpm": tempo})
    assert json.loads(block.text)["error_code"] == "INVALID_PARAMETER"


@pytest.mark.parametrize("tempo", [-60, 0])
async def test_start_practice_returns_invalid_parameter_and_leaves_no_session(registry, tempo):
    [block] = await call_tool("start_practice", {"musicxml": FOUR_NOTE_MUSICXML, "part": "S", "tempo_bpm": tempo})
    assert json.loads(block.text)["error_code"] == "INVALID_PARAMETER"
    assert registry.list() == []


def test_a_good_tempo_still_starts(registry):
    session = ScoreSession(FOUR_NOTE_MUSICXML, "Soprano")
    session.start(tempo_bpm=90, source=MemorySource())
    assert session.tempo_bpm == 90


async def test_the_schemas_bound_the_tempo():
    tools = {t.name: t for t in await list_tools()}
    for name in ("start_monitoring", "start_practice"):
        prop = tools[name].input_schema["properties"]["tempo_bpm"]
        assert (prop["minimum"], prop["maximum"]) == (MIN_TEMPO_BPM, MAX_TEMPO_BPM)
