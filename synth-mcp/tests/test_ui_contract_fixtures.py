"""synth-mcp results recorded as JSON fixtures for the UI tests (UIP-2).

Each test runs the real tool in-process (only FluidSynth is faked) and compares the result with
ui/test/fixtures/contracts/synth-mcp/. The UI's Vitest suite checks the same files against the
Studio's server inventory. After an intended change to a result:
``UPDATE_UI_CONTRACTS=1 pytest tests/test_ui_contract_fixtures.py`` and commit the fixtures.
"""

import json
import wave
from pathlib import Path

import pytest
from sheet_music_mcp_core.testing import check_ui_contract, volatile_ids

import synth_mcp.clip as clip
import synth_mcp.server as server

FIXTURES = Path(__file__).resolve().parents[2] / "ui" / "test" / "fixtures" / "contracts" / "synth-mcp"

ONE_PART = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>
  <part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>
</score-partwise>"""


@pytest.fixture
def output_root(tmp_path, monkeypatch):
    root = tmp_path / "root"
    root.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(root))
    return root


@pytest.fixture
def rendered(monkeypatch):
    """A fake FluidSynth: 0.1 s of mono 16 kHz silence."""

    def fake(midi_bytes, output_path):
        with wave.open(str(output_path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b"\0\0" * 1600)
        return 0.1

    monkeypatch.setattr(clip, "synthesize_midi", fake)


def _stable(root: Path, audio_id: str):
    """Names the per-run output folder and audio id, and leaves the inline clip's bytes out."""

    def normalize(payload):
        text = json.dumps(payload)
        for value, name in ((root.resolve().as_uri(), "<output-uri>"), (str(root), "<output-root>"), (audio_id, "<audio-id>")):
            text = text.replace(value, name)
        data = json.loads(text)
        for block in data["content"]:
            if block.get("type") == "audio":
                block["data"] = "<wav-base64>"
        return volatile_ids(data)

    return normalize


async def test_starting_pitches(output_root, rendered):
    result = await server.call_tool_result("starting_pitches", {"musicxml": ONE_PART, "output_path": "start.wav"})

    check_ui_contract(
        FIXTURES / "starting_pitches.json", result, normalize=_stable(output_root, result.structured_content["audio_id"])
    )
