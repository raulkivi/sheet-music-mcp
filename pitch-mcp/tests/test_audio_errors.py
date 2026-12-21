"""Audio errors name the parameter, never a path or raw OSError text (security follow-up).

The detail (the resolved path, the operating system's reason) goes to the server log at warning
level. The error codes are unchanged.
"""

from __future__ import annotations

import json
import logging
import os
import wave

import pytest

from pitch_mcp import pitch_detector
from pitch_mcp.engine import ProcessingError, analyze_recording
from pitch_mcp.server import call_tool_result
from pitch_mcp.utils import validate_audio_path

from .test_engine import FOUR_NOTE_MUSICXML
from .wav_files import pcm_wav

FOLDER = "private-takes-folder"


@pytest.fixture
def folder(audio_root):
    path = audio_root / FOLDER
    path.mkdir()
    return path


def _assert_no_path(message: str, folder) -> None:
    assert "/" not in message and "\\" not in message, message
    assert FOLDER not in message
    assert folder.parent.name not in message


async def _analyze(path) -> dict:
    result = await call_tool_result(
        "analyze_recording", {"audio_path": str(path), "musicxml": FOUR_NOTE_MUSICXML, "part": "S"}
    )
    assert result.is_error
    return json.loads(result.content[0].text)


async def test_a_missing_recording_names_the_parameter_only(folder, caplog):
    with caplog.at_level(logging.WARNING):
        payload = await _analyze(folder / "missing.wav")

    assert payload["error_code"] == "FILE_NOT_FOUND"
    assert payload["error"] == "audio_path: file not found"
    _assert_no_path(payload["error"] + payload.get("hint", ""), folder)
    assert any(FOLDER in record.getMessage() for record in caplog.records)


async def test_an_unreadable_recording_hides_the_operating_system_text(folder, monkeypatch, caplog):
    audio = pcm_wav(folder / "take.wav")

    def denied(*_args, **_kwargs):
        raise PermissionError(13, "Permission denied", str(audio))

    monkeypatch.setattr(wave, "open", denied)
    with caplog.at_level(logging.WARNING):
        payload = await _analyze(audio)

    assert payload["error_code"] == "UNSUPPORTED_FORMAT"
    assert payload["error"] == "audio_path: the file could not be read"
    _assert_no_path(payload["error"], folder)
    assert "Permission denied" not in payload["error"]
    assert any("Permission denied" in record.getMessage() for record in caplog.records)


def test_validate_audio_path_messages_hold_no_path(tmp_path):
    missing = tmp_path / FOLDER / "missing.wav"

    ok, reason = validate_audio_path(str(missing))

    assert not ok
    assert reason == "audio_path: file not found"


def test_the_engine_reports_a_missing_recording_without_its_path(tmp_path):
    with pytest.raises(ProcessingError) as info:
        analyze_recording(str(tmp_path / FOLDER / "missing.wav"), FOUR_NOTE_MUSICXML, "S")

    assert info.value.error_code == "FILE_NOT_FOUND"
    assert str(info.value) == "audio_path: file not found"


def test_the_engine_hides_the_path_of_a_recording_that_vanished_before_detection(tmp_path, monkeypatch):
    audio = pcm_wav(tmp_path / "take.wav")

    def vanished(path):
        raise FileNotFoundError(f"Audio file not found: {os.fspath(path)!r}")

    monkeypatch.setattr(pitch_detector, "detect_pitches", vanished)
    with pytest.raises(ProcessingError) as info:
        analyze_recording(str(audio), FOUR_NOTE_MUSICXML, "S")

    assert info.value.error_code == "FILE_NOT_FOUND"
    assert str(info.value) == "audio_path: file not found"


def test_the_detector_reports_a_missing_file_without_its_path(tmp_path):
    with pytest.raises(FileNotFoundError) as info:
        pitch_detector.detect_pitches(str(tmp_path / FOLDER / "missing.wav"))

    assert FOLDER not in str(info.value)
