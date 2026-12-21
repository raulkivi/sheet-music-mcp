"""Error messages never show the server's file-system paths (core public_message)."""

import json

from synth_mcp.server import call_tool

from .midi_helpers import fixture

SATB = fixture("satb_4bars.musicxml")
SECRET = "/home/alice/soundfonts/TimGM6mb.sf2"


async def test_a_synthesis_failure_hides_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))

    def broken(*_args, **_kwargs):
        raise RuntimeError(f"cannot load soundfont {SECRET}")

    monkeypatch.setattr("synth_mcp.server.synthesize_midi", broken)
    result = await call_tool("synthesize", {"musicxml": SATB})

    payload = json.loads(result[0].text)
    assert payload == {"error": "Synthesis failed: cannot load soundfont <path>", "error_code": "PROCESSING_FAILED"}


async def test_a_midi_failure_hides_paths(monkeypatch, tmp_path):
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))

    def broken(*_args, **_kwargs):
        raise RuntimeError(f"cannot write {SECRET}")

    monkeypatch.setattr("synth_mcp.server.extract_midi", broken)
    result = await call_tool("synthesize", {"musicxml": SATB})

    payload = json.loads(result[0].text)
    assert payload == {"error": "MIDI extraction failed: cannot write <path>", "error_code": "PROCESSING_FAILED"}
