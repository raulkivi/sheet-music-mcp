"""The results the Practice Coach reads, recorded as JSON fixtures for the UI tests (UIP-2).

Each test runs the real tool in-process (the engine, the presenter and the server handler; only
the microphone is faked) and compares the result with ui/test/fixtures/contracts/pitch-mcp/. The
UI's Vitest suite loads the same files. After an intended change to a result:
``UPDATE_UI_CONTRACTS=1 pytest tests/test_ui_contract_fixtures.py`` and commit the fixtures.
"""

from pathlib import Path

import pytest
from sheet_music_mcp_core.testing import check_ui_contract

import pitch_mcp.server as server
from pitch_mcp import engine
from pitch_mcp.engine import SessionRegistry

from . import simulated_singer as singer
from .test_practice import SIX_BARS, mic  # noqa: F401  (mic is a fixture)

FIXTURES = Path(__file__).resolve().parents[2] / "ui" / "test" / "fixtures" / "contracts" / "pitch-mcp"


def contract(tool: str, result) -> None:
    check_ui_contract(FIXTURES / f"{tool}.json", result)


@pytest.fixture
def clocked_registry(monkeypatch, mic):  # noqa: F811
    # list_sessions reports idle_seconds from the registry clock; a frozen clock keeps it stable.
    monkeypatch.setattr(engine, "_registry", SessionRegistry(idle_minutes=10, clock=lambda: 0.0))


async def test_the_coach_session_tools(clocked_registry):
    contract("load_score", await server.call_tool_result("load_score", {"musicxml": SIX_BARS, "part": "Soprano"}))
    started = await server.call_tool_result("start_practice", {"musicxml": SIX_BARS, "part": "Soprano", "tempo_bpm": 100})
    contract("start_practice", started)
    session_id = started.structured_content["session_id"]
    contract("list_sessions", await server.call_tool_result("list_sessions", {}))
    contract("get_current_position", await server.call_tool_result("get_current_position", {"session_id": session_id}))
    contract("get_score_for_session", await server.call_tool_result("get_score_for_session", {"session_id": session_id}))
    contract("stop_monitoring", await server.call_tool_result("stop_monitoring", {"session_id": session_id}))


async def test_the_offline_analysis(audio_root, clocked_registry):
    notes = singer.sung_notes(singer.reference_notes(SIX_BARS, "Soprano"))
    take = audio_root / "take.wav"
    singer.write_wav(take, singer.render(singer.sharpen(notes, 2, 30)))
    result = await server.call_tool_result("analyze_recording", {"audio_path": str(take), "musicxml": SIX_BARS, "part": "Soprano"})
    contract("analyze_recording", result)
