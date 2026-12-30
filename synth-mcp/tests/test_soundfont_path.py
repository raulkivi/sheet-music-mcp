"""SYNTH_SOUNDFONT_PATH may start with ``~``: client configs are JSON, where no shell expands it."""

from unittest.mock import patch

import pytest

from synth_mcp import engine, health
from synth_mcp.engine import ProcessingError, synthesize_midi

MINIMAL_MIDI = b"MThd\x00\x00\x00\x06\x00\x01\x00\x01\x00\x60"


@pytest.fixture
def home_soundfont(monkeypatch, tmp_path):
    """A soundfont in a temporary home folder, configured as ``~/sounds/dummy.sf2``."""
    soundfont = tmp_path / "sounds" / "dummy.sf2"
    soundfont.parent.mkdir()
    soundfont.write_bytes(b"RIFF")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SYNTH_SOUNDFONT_PATH", "~/sounds/dummy.sf2")
    return soundfont


def test_the_configured_path_has_the_home_folder_expanded(home_soundfont):
    assert engine.configured_soundfont() == str(home_soundfont)


def test_an_unset_variable_is_an_empty_path(monkeypatch):
    monkeypatch.delenv("SYNTH_SOUNDFONT_PATH", raising=False)
    assert engine.configured_soundfont() == ""


def test_an_absolute_path_is_kept(monkeypatch):
    monkeypatch.setenv("SYNTH_SOUNDFONT_PATH", "/nonexistent/soundfont.sf2")
    assert engine.configured_soundfont() == "/nonexistent/soundfont.sf2"


def test_synthesis_finds_a_soundfont_under_the_home_folder(home_soundfont, tmp_path):
    with patch.dict("sys.modules", {"fluidsynth": None}):
        with pytest.raises(ProcessingError) as exc:
            synthesize_midi(MINIMAL_MIDI, str(tmp_path / "out.wav"))
    # It got past the soundfont check and stopped at the missing FluidSynth binding.
    assert "not found" not in str(exc.value).lower()
    assert "FluidSynth" in str(exc.value)


def test_the_health_probe_finds_a_soundfont_under_the_home_folder(home_soundfont):
    probe = health.probe()
    assert probe.soundfont_ok is True
    assert probe.soundfont_path == str(home_soundfont)


async def test_list_capabilities_reports_a_soundfont_under_the_home_folder(home_soundfont):
    import json

    import synth_mcp.server as server

    result = await server.call_tool_result("list_capabilities", {})
    assert json.loads(result.content[0].text)["soundfont_loaded"] is True
