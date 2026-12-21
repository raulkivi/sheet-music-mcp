"""Error messages never show the server's file-system paths (core public_message)."""

import json

import music21.converter
import pytest

import musicxml_abc_mcp.server as server
from musicxml_abc_mcp import engine
from musicxml_abc_mcp.engine import ProcessingError

from .test_server import MINIMAL_MUSICXML

SECRET = "/home/alice/private/score.musicxml"


async def test_an_unexpected_error_hides_paths(monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError(f"cannot open {SECRET}")

    monkeypatch.setattr(server, "musicxml_to_abc", boom)
    result = await server.call_tool_result("musicxml_to_abc", {"musicxml": MINIMAL_MUSICXML})

    payload = json.loads(result.content[0].text)
    assert payload == {"error": "Unexpected error: cannot open <path>", "error_code": "PROCESSING_FAILED"}


def test_a_parse_error_hides_paths(monkeypatch):
    def broken(*_args, **_kwargs):
        raise OSError(f"cannot write the temporary copy {SECRET}")

    monkeypatch.setattr(music21.converter, "parseData", broken)
    with pytest.raises(ProcessingError) as info:
        engine.musicxml_to_abc(MINIMAL_MUSICXML)

    assert info.value.error_code == "INVALID_INPUT"
    assert str(info.value) == "Failed to parse MusicXML: cannot write the temporary copy <path>"
