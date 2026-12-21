"""Audio paths are read only inside the read roots (owner decision 2026-12-21, W2-3).

The read roots are the output root, the client's MCP roots and SHEET_MUSIC_INPUT_ROOTS, as for
score paths (docs/conventions.md, Read policy). An outside `audio_path` is refused with
INVALID_PARAMETER before the file is opened, its header is read or any analysis starts. Inline
audio (`push_audio_chunk`) has no path and is not affected.
"""

from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path

import pytest

import pitch_mcp.server as srv
from pitch_mcp.server import call_tool_result

from .wav_files import pcm_wav

SCORE = (
    '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">'
    '<part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>'
    '<part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>'
    "<note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration>"
    "<type>whole</type></note></measure></part></score-partwise>"
)
ANALYSIS = {"notes": [], "summary": {}, "highlights": []}
PARAM = "audio_path"


@pytest.fixture
def out(tmp_path, monkeypatch):
    """The output root; no SHEET_MUSIC_INPUT_ROOTS."""
    root = tmp_path / "out"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return root.resolve()


@pytest.fixture
def elsewhere(tmp_path):
    folder = tmp_path / "elsewhere"
    folder.mkdir()
    return folder.resolve()


@pytest.fixture
def opened(monkeypatch):
    """Record every file whose header is read and every analysis, by the open file's name (the
    resolved path); never really analyze."""
    calls: dict[str, list[str]] = {"validated": [], "analyzed": []}
    real_validate = srv.validate_audio_source

    def validate(audio):
        calls["validated"].append(audio.name)
        return real_validate(audio)

    def analyze(audio, musicxml, part_id, **options):
        calls["analyzed"].append(audio.name)
        return dict(ANALYSIS)

    monkeypatch.setattr(srv, "validate_audio_source", validate)
    monkeypatch.setattr(srv, "analyze_recording", analyze)
    monkeypatch.setattr(srv, "present_analysis", lambda result: ([], {}))
    return calls


def _wav(folder: Path, name: str = "take.wav") -> Path:
    path = folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    return pcm_wav(path)


def _analyze(audio_path: str):
    arguments = {"audio_path": audio_path, "musicxml": SCORE, "part": "P1"}
    return asyncio.run(call_tool_result("analyze_recording", arguments))


def _refused(audio_path: str) -> dict:
    result = _analyze(audio_path)
    assert result.is_error, result.content[0].text
    payload = json.loads(result.content[0].text)
    assert payload["error_code"] == "INVALID_PARAMETER"
    assert payload["error"] == f"{PARAM} must be inside one of the allowed folders"
    assert "SHEET_MUSIC_INPUT_ROOTS" in payload["hint"]
    return payload


def _ok(audio_path: str) -> None:
    result = _analyze(audio_path)
    assert not result.is_error, result.content[0].text


def test_outside_audio_is_refused_before_it_is_opened(out, elsewhere, opened):
    outside = _wav(elsewhere)

    payload = _refused(str(outside))

    assert str(elsewhere) not in payload["error"] + payload["hint"]
    assert opened == {"validated": [], "analyzed": []}


def test_missing_outside_audio_gets_the_same_error_as_an_existing_one(out, elsewhere, opened):
    existing = _refused(str(_wav(elsewhere)))
    missing = _refused(str(elsewhere / "missing.wav"))

    assert existing == missing
    assert opened == {"validated": [], "analyzed": []}


def test_audio_inside_the_output_root_still_works(out, opened):
    inside = _wav(out / "takes")

    _ok(str(inside))

    assert opened["analyzed"] == [str(inside)]


def test_relative_path_resolves_against_the_output_root(out, opened, tmp_path, monkeypatch):
    _wav(out / "takes")
    monkeypatch.chdir(tmp_path)

    _ok("takes/take.wav")

    assert opened["analyzed"] == [str(out / "takes" / "take.wav")]


def test_audio_in_an_input_root_works(out, elsewhere, opened, monkeypatch):
    monkeypatch.setenv("SHEET_MUSIC_INPUT_ROOTS", str(elsewhere))
    audio = _wav(elsewhere)

    _ok(str(audio))

    assert opened["analyzed"] == [str(audio)]


def test_symlink_inside_pointing_out_is_refused(out, elsewhere, opened):
    (out / "link.wav").symlink_to(_wav(elsewhere))

    _refused(str(out / "link.wav"))

    assert opened == {"validated": [], "analyzed": []}


def test_parent_traversal_is_refused(out, elsewhere, opened):
    _wav(elsewhere)

    _refused(str(out / ".." / "elsewhere" / "take.wav"))
    _refused("../elsewhere/take.wav")

    assert opened == {"validated": [], "analyzed": []}


def test_client_roots_extend_the_allowed_set(out, elsewhere, opened, monkeypatch):
    audio = _wav(elsewhere)

    async def roots(ctx):
        return [elsewhere]

    monkeypatch.setattr(srv, "client_roots", roots)

    _ok(str(audio))

    assert opened["analyzed"] == [str(audio)]


def test_confined_path_keeps_the_format_check(out, opened):
    not_wav = out / "take.wav"
    not_wav.write_bytes(b"ID3 not a wav")

    result = _analyze(str(not_wav))

    assert result.is_error
    assert json.loads(result.content[0].text)["error_code"] == "UNSUPPORTED_FORMAT"
    assert opened["analyzed"] == []


def test_missing_file_inside_a_root_is_still_file_not_found(out, opened):
    result = _analyze(str(out / "missing.wav"))

    assert result.is_error
    assert json.loads(result.content[0].text)["error_code"] == "FILE_NOT_FOUND"


def test_the_audio_path_description_names_the_allowed_folders():
    tools = {entry.name: entry for entry in asyncio.run(srv.list_tools())}

    description = tools["analyze_recording"].input_schema["properties"][PARAM]["description"]
    assert "SHEET_MUSIC_INPUT_ROOTS" in description


def test_no_other_tool_takes_a_file_path():
    """audio_path is the only non-score input path; score paths go through the core loader."""
    score_paths = {"musicxml_path"}
    for tool in asyncio.run(srv.list_tools()):
        for name in tool.input_schema.get("properties", {}):
            if name.endswith("_path") and name not in score_paths:
                assert (tool.name, name) == ("analyze_recording", PARAM)


def test_inline_audio_is_not_a_path(out):
    loaded = asyncio.run(call_tool_result("load_score", {"musicxml": SCORE, "part": "P1"}))
    session_id = json.loads(loaded.content[0].text)["session_id"]
    try:
        started = asyncio.run(
            call_tool_result("start_monitoring", {"session_id": session_id, "source": "pushed"})
        )
        assert not started.is_error, started.content[0].text
        pcm = base64.b64encode(bytes(2 * 1600)).decode()
        pushed = asyncio.run(
            call_tool_result(
                "push_audio_chunk", {"session_id": session_id, "pcm_b64": pcm, "sample_rate": 16000}
            )
        )
        assert not pushed.is_error, pushed.content[0].text
    finally:
        asyncio.run(call_tool_result("stop_monitoring", {"session_id": session_id}))
