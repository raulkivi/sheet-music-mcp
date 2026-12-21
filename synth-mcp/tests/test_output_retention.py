"""SYN-13: generated WAVs are not kept forever (core C3 retention), caller files are never deleted.

The core decides when: a file synthesize created under a generated name is deleted by the
artifact store's retention sweep once older than the retention age; expiry of its audio_id
alone deletes nothing (docs/conventions.md, artifacts).
"""

import json
from pathlib import Path

from sheet_music_mcp_core.artifacts import FileArtifactStore

from synth_mcp.server import call_tool

from .conftest import use_store
from .midi_helpers import fake_render, fixture

SATB = fixture("satb_4bars.musicxml")
DAY = 86400.0


class Clock:
    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self):
        return self.now


async def _synthesize(**arguments):
    return json.loads((await call_tool("synthesize", {"musicxml": SATB, **arguments}))[0].text)


async def test_generated_wav_is_deleted_after_the_retention_age(tmp_path, monkeypatch):
    wall, mono = Clock(), Clock()
    store = FileArtifactStore(retention_seconds=30 * DAY, wall_clock=wall, clock=mono)
    use_store(monkeypatch, store)
    monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)

    old = Path((await _synthesize())["audio_path"])
    kept = tmp_path / "mine.wav"
    await _synthesize(output_path=str(kept))
    assert old.is_file() and kept.is_file()

    wall.now += 31 * DAY
    assert store.sweep() == 1
    assert not old.exists()
    assert kept.is_file()  # a caller-chosen output_path is never deleted


async def test_expired_audio_id_alone_keeps_the_file(tmp_path, monkeypatch):
    wall, mono = Clock(), Clock()
    store = FileArtifactStore(retention_seconds=30 * DAY, wall_clock=wall, clock=mono)
    use_store(monkeypatch, store)
    monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)

    path = Path((await _synthesize())["audio_path"])
    mono.now += 2 * 3600  # past the one-hour audio_id TTL
    store.sweep()
    assert path.is_file()
