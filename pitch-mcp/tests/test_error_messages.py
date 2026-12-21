"""Error messages never show the server's file-system paths (core public_message)."""

import json

import pytest

import pitch_mcp.server as server
from pitch_mcp.engine import ProcessingError, analyze_recording

from .test_engine import FOUR_NOTE_MUSICXML

SECRET = "/home/alice/private/take.wav"


def test_a_detection_failure_hides_paths(monkeypatch, tmp_path):
    audio = tmp_path / "take.wav"
    audio.write_bytes(b"RIFF")

    def broken(path):
        raise RuntimeError(f"Failed to load audio file '{SECRET}': unsupported format")

    monkeypatch.setattr("pitch_mcp.pitch_detector.detect_pitches", broken)
    with pytest.raises(ProcessingError) as info:
        analyze_recording(str(audio), FOUR_NOTE_MUSICXML, "Soprano")

    assert info.value.error_code == "PROCESSING_FAILED"
    assert str(info.value) == "Pitch detection failed: Failed to load audio file <path>: unsupported format"


async def test_an_unexpected_error_hides_paths(monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError(f"cannot open {SECRET}")

    monkeypatch.setattr(server, "load_score", boom)
    result = await server.call_tool_result(
        "load_score", {"musicxml": FOUR_NOTE_MUSICXML, "part_id": "Soprano"}
    )

    payload = json.loads(result.content[0].text)
    assert payload == {"error": "Unexpected error: cannot open <path>", "error_code": "PROCESSING_FAILED"}
