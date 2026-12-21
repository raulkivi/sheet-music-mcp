"""Error messages never show the server's file-system paths (core public_message)."""

import json
from pathlib import Path

import pytest

import comparer_mcp.server as server
from comparer_mcp import engine
from comparer_mcp.engine import ProcessingError

from .xmlbuild import bar, part, score

XML = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")))
SECRET = "/home/alice/private/score.musicxml"


async def test_an_unexpected_error_hides_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))

    def boom(*_args, **_kwargs):
        raise RuntimeError(f"cannot open {SECRET}")

    monkeypatch.setattr(server, "compare", boom)
    result = await server.call_tool_result("compare_scores", {"reference_xml": XML, "target_xml": XML})

    payload = json.loads(result.content[0].text)
    assert payload == {"error": "Unexpected error: cannot open <path>", "error_code": "PROCESSING_FAILED"}


def test_a_parse_error_hides_paths(monkeypatch):
    def broken(*_args, **_kwargs):
        raise OSError(f"[Errno 2] No such file or directory: '{SECRET}'")

    monkeypatch.setattr(engine.converter, "parse", broken)
    with pytest.raises(ProcessingError) as info:
        engine._parse_score_from_path(Path(SECRET))

    assert info.value.error_code == "INVALID_INPUT"
    assert "/home/alice" not in str(info.value)
    assert str(info.value) == "Failed to parse MusicXML file: [Errno 2] No such file or directory: <path>"
