"""analyze_recording opens the recording once, through the core open_confined_input.

The header check, the limits and the analysis all read that one open file, so a symlink swapped
in for the checked file afterwards is never followed. Engine callers may still pass a path.
"""

from __future__ import annotations

import io
import json
import wave

import pytest

import pitch_mcp.server as srv
from pitch_mcp.engine import analyze_recording
from pitch_mcp.pitch_detector import detect_pitches
from pitch_mcp.server import call_tool_result
from pitch_mcp.utils import validate_audio_source

from . import simulated_singer as singer
from .score_builder import melody
from .test_engine import FOUR_NOTE_MUSICXML
from .wav_files import pcm_wav

SCORE = melody(["C4", "E4", "G4", "C5"], bpm=120)


@pytest.fixture
def out(tmp_path, monkeypatch):
    root = tmp_path / "out"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return root.resolve()


@pytest.fixture
def received(monkeypatch):
    """What the engine is given, and the bytes it can read from it."""
    calls: list = []

    def analyze(audio, musicxml, part_id, **options):
        audio.seek(0)
        calls.append((audio, audio.read()))
        return {}

    monkeypatch.setattr(srv, "analyze_recording", analyze)
    monkeypatch.setattr(srv, "present_analysis", lambda result: ([], {}))
    return calls


async def _analyze(path):
    return await call_tool_result(
        "analyze_recording", {"audio_path": str(path), "musicxml": FOUR_NOTE_MUSICXML, "part": "S"}
    )


async def test_the_engine_gets_the_open_file_not_the_name(out, received):
    audio = pcm_wav(out / "take.wav")

    result = await _analyze(audio)

    assert not result.is_error, result.content[0].text
    [(handle, data)] = received
    assert not isinstance(handle, str)
    assert handle.name == str(audio)
    assert data == audio.read_bytes()
    assert handle.closed


async def test_the_name_is_never_opened_again(out, received, monkeypatch):
    audio = pcm_wav(out / "take.wav")
    by_name: list = []
    real = wave.open

    def recording(source, mode=None):
        if not hasattr(source, "read"):
            by_name.append(source)
        return real(source, mode)

    monkeypatch.setattr(wave, "open", recording)

    result = await _analyze(audio)

    assert not result.is_error, result.content[0].text
    assert by_name == []


async def test_a_symlink_swapped_in_after_the_open_is_not_followed(out, received, tmp_path, monkeypatch):
    audio = pcm_wav(out / "take.wav", seconds=0.1)
    original = audio.read_bytes()
    secret = pcm_wav(tmp_path / "secret.wav", seconds=0.3)
    real = srv.open_confined_input

    def open_then_swap(*args, **kwargs):
        handle = real(*args, **kwargs)
        audio.unlink()
        audio.symlink_to(secret)
        return handle

    monkeypatch.setattr(srv, "open_confined_input", open_then_swap)

    result = await _analyze(audio)

    assert not result.is_error, result.content[0].text
    assert received[0][1] == original


async def test_a_symlink_swapped_in_before_the_open_is_refused(out, received, tmp_path, monkeypatch):
    import sheet_music_mcp_core.paths as core_paths

    audio = pcm_wav(out / "take.wav")
    secret = pcm_wav(tmp_path / "secret.wav")
    real = core_paths.confine_input_path

    def checked_then_swapped(*args, **kwargs):
        resolved = real(*args, **kwargs)
        if not audio.is_symlink():
            audio.unlink()
            audio.symlink_to(secret)
        return resolved

    monkeypatch.setattr(core_paths, "confine_input_path", checked_then_swapped)

    result = await _analyze(audio)

    assert result.is_error
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "INVALID_PARAMETER"
    assert payload["error"] == "audio_path must be inside one of the allowed folders"
    assert received == []


async def test_the_file_is_closed_when_a_check_fails(out, received, monkeypatch):
    audio = pcm_wav(out / "take.wav", 3)  # 24-bit: refused by the header check
    opened: list = []
    real = srv.open_confined_input

    def recording(*args, **kwargs):
        opened.append(real(*args, **kwargs))
        return opened[-1]

    monkeypatch.setattr(srv, "open_confined_input", recording)

    result = await _analyze(audio)

    assert json.loads(result.content[0].text)["error_code"] == "UNSUPPORTED_FORMAT"
    assert [handle.closed for handle in opened] == [True]


def test_validate_audio_source_reads_an_open_file_and_rewinds_it(tmp_path):
    audio = pcm_wav(tmp_path / "take.wav")
    with open(audio, "rb") as handle:
        handle.seek(10)
        assert validate_audio_source(handle) == (True, "")
        assert handle.tell() == 0

    assert validate_audio_source(io.BytesIO(b"ID3 not a wav"))[0] is False


def test_the_engine_analyzes_an_open_file_like_a_path(tmp_path):
    path = tmp_path / "take.wav"
    singer.write_wav(path, singer.render(singer.sung_notes(singer.reference_notes(SCORE))))

    by_path = analyze_recording(str(path), SCORE, "Soprano")
    with open(path, "rb") as handle:
        by_file = analyze_recording(handle, SCORE, "Soprano")

    assert by_file == by_path


def test_the_detector_reads_an_open_file(tmp_path):
    path = tmp_path / "take.wav"
    singer.write_wav(path, singer.render(singer.sung_notes(singer.reference_notes(SCORE))))

    with open(path, "rb") as handle:
        assert detect_pitches(handle) == detect_pitches(str(path))
