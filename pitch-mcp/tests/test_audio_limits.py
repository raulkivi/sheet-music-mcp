"""A recording has a size and a duration limit (security follow-up).

File size by stat (PITCH_MAX_AUDIO_BYTES, default 200 MiB) and duration from the WAV header
(PITCH_MAX_AUDIO_SECONDS, default 30 minutes). Over either is FILE_TOO_LARGE, checked after the
folder check and before any sample is read. Invalid or non-positive values fall back to the
default with a logged warning.
"""

from __future__ import annotations

import json
import logging

import pytest

import pitch_mcp.server as srv
from pitch_mcp.server import call_tool_result
from pitch_mcp.utils import (
    DEFAULT_MAX_AUDIO_BYTES,
    DEFAULT_MAX_AUDIO_SECONDS,
    max_audio_bytes,
    max_audio_seconds,
)

from .test_engine import FOUR_NOTE_MUSICXML
from .wav_files import pcm_wav


@pytest.fixture
def analyzed(monkeypatch):
    calls: list = []

    def analyze(audio, musicxml, part_id, **options):
        calls.append(audio)
        return {}

    monkeypatch.setattr(srv, "analyze_recording", analyze)
    monkeypatch.setattr(srv, "present_analysis", lambda result: ([], {}))
    return calls


@pytest.fixture(autouse=True)
def no_limits_set(monkeypatch):
    monkeypatch.delenv("PITCH_MAX_AUDIO_BYTES", raising=False)
    monkeypatch.delenv("PITCH_MAX_AUDIO_SECONDS", raising=False)


async def _analyze(path):
    return await call_tool_result(
        "analyze_recording", {"audio_path": str(path), "musicxml": FOUR_NOTE_MUSICXML, "part": "S"}
    )


def test_the_defaults_are_200_mib_and_30_minutes():
    assert DEFAULT_MAX_AUDIO_BYTES == 200 * 1024 * 1024
    assert DEFAULT_MAX_AUDIO_SECONDS == 30 * 60
    assert max_audio_bytes({}) == DEFAULT_MAX_AUDIO_BYTES
    assert max_audio_seconds({}) == DEFAULT_MAX_AUDIO_SECONDS


def test_valid_values_are_used():
    assert max_audio_bytes({"PITCH_MAX_AUDIO_BYTES": " 1048576 "}) == 1048576
    assert max_audio_seconds({"PITCH_MAX_AUDIO_SECONDS": "90"}) == 90
    assert max_audio_seconds({"PITCH_MAX_AUDIO_SECONDS": "0.5"}) == 0.5


@pytest.mark.parametrize("raw", ["abc", "0", "-5", "1.5", "nan"])
def test_an_invalid_byte_limit_falls_back_with_a_warning(raw, caplog):
    with caplog.at_level(logging.WARNING):
        assert max_audio_bytes({"PITCH_MAX_AUDIO_BYTES": raw}) == DEFAULT_MAX_AUDIO_BYTES
    assert any("PITCH_MAX_AUDIO_BYTES" in record.getMessage() for record in caplog.records)


@pytest.mark.parametrize("raw", ["abc", "0", "-5", "nan", "inf"])
def test_an_invalid_duration_limit_falls_back_with_a_warning(raw, caplog):
    with caplog.at_level(logging.WARNING):
        assert max_audio_seconds({"PITCH_MAX_AUDIO_SECONDS": raw}) == DEFAULT_MAX_AUDIO_SECONDS
    assert any("PITCH_MAX_AUDIO_SECONDS" in record.getMessage() for record in caplog.records)


def test_an_empty_value_is_the_default_without_a_warning(caplog):
    with caplog.at_level(logging.WARNING):
        assert max_audio_bytes({"PITCH_MAX_AUDIO_BYTES": ""}) == DEFAULT_MAX_AUDIO_BYTES
        assert max_audio_seconds({"PITCH_MAX_AUDIO_SECONDS": " "}) == DEFAULT_MAX_AUDIO_SECONDS
    assert caplog.records == []


async def test_a_recording_over_the_size_limit_is_refused(audio_root, analyzed, monkeypatch):
    audio = pcm_wav(audio_root / "take.wav")
    monkeypatch.setenv("PITCH_MAX_AUDIO_BYTES", "100")

    result = await _analyze(audio)

    assert result.is_error
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "FILE_TOO_LARGE"
    assert "100 bytes" in payload["error"]
    assert "PITCH_MAX_AUDIO_BYTES" in payload["error"] + payload.get("hint", "")
    assert str(audio_root) not in json.dumps(payload)
    assert "/" not in payload["error"]
    assert analyzed == []


async def test_a_recording_over_the_duration_limit_is_refused(audio_root, analyzed, monkeypatch):
    audio = pcm_wav(audio_root / "take.wav", seconds=0.5)
    monkeypatch.setenv("PITCH_MAX_AUDIO_SECONDS", "0.25")

    result = await _analyze(audio)

    assert result.is_error
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "FILE_TOO_LARGE"
    assert "0.25 seconds" in payload["error"]
    assert "PITCH_MAX_AUDIO_SECONDS" in payload["error"] + payload.get("hint", "")
    assert str(audio_root) not in json.dumps(payload)
    assert analyzed == []


async def test_a_recording_within_both_limits_is_analyzed(audio_root, analyzed, monkeypatch):
    audio = pcm_wav(audio_root / "take.wav", seconds=0.5)
    monkeypatch.setenv("PITCH_MAX_AUDIO_SECONDS", "1")
    monkeypatch.setenv("PITCH_MAX_AUDIO_BYTES", str(audio.stat().st_size))

    result = await _analyze(audio)

    assert not result.is_error, result.content[0].text
    assert len(analyzed) == 1


async def test_the_folder_check_comes_first(tmp_path, analyzed, monkeypatch):
    root = tmp_path / "out"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    outside = pcm_wav(tmp_path / "take.wav")
    monkeypatch.setenv("PITCH_MAX_AUDIO_BYTES", "100")

    result = await _analyze(outside)

    assert json.loads(result.content[0].text)["error_code"] == "INVALID_PARAMETER"
