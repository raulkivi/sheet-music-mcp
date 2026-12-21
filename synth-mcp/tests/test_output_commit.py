"""WAV files are created exclusively (core OutputCommitter; core remediation C2).

FluidSynth is never used: synthesize_midi is replaced by fakes that write a small WAV.
"""

import json
import threading
import wave
from pathlib import Path

import pytest
from sheet_music_mcp_core import paths as core_paths

import synth_mcp.clip as clip
import synth_mcp.server as server
from synth_mcp.server import call_tool

from .test_server import VALID_MUSICXML


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    monkeypatch.delenv("SHEET_MUSIC_INPUT_ROOTS", raising=False)
    return out.resolve()


def _write_wav(path, frames=800):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b"\0\0" * frames)


def _fake_synth(before_return=None, calls=None):
    def fake(midi_bytes, output_path):
        if calls is not None:
            calls.append(output_path)
        _write_wav(output_path)
        if before_return:
            before_return(output_path)
        return 0.1

    return fake


def _error(result):
    return json.loads(result[0].text)


class TestSynthesizeCommitsExclusively:
    async def test_wav_is_published_and_no_temporary_file_is_left(self, root, monkeypatch):
        calls = []
        monkeypatch.setattr(server, "synthesize_midi", _fake_synth(calls=calls))
        target = root / "practice.wav"

        result = await call_tool("synthesize", {"musicxml": VALID_MUSICXML, "output_path": str(target)})

        assert json.loads(result[0].text)["audio_path"] == str(target)
        assert calls[0] != str(target)
        assert [path.name for path in root.iterdir()] == ["practice.wav"]

    async def test_symlink_planted_during_synthesis_is_not_followed(self, root, tmp_path, monkeypatch):
        victim = tmp_path / "victim.txt"
        victim.write_bytes(b"precious")
        target = root / "practice.wav"
        monkeypatch.setattr(server, "synthesize_midi", _fake_synth(lambda path: target.symlink_to(victim)))

        result = await call_tool("synthesize", {"musicxml": VALID_MUSICXML, "output_path": str(target)})

        assert _error(result)["error_code"] == "INVALID_PARAMETER"
        assert "already exists" in _error(result)["error"]
        assert victim.read_bytes() == b"precious"
        assert [path.name for path in root.iterdir()] == ["practice.wav"]

    async def test_file_created_during_synthesis_is_not_replaced(self, root, monkeypatch):
        # The second of two concurrent calls with one output_path: the first already published.
        target = root / "practice.wav"
        monkeypatch.setattr(server, "synthesize_midi", _fake_synth(lambda path: target.write_bytes(b"first")))

        result = await call_tool("synthesize", {"musicxml": VALID_MUSICXML, "output_path": str(target)})

        assert _error(result)["error_code"] == "INVALID_PARAMETER"
        assert target.read_bytes() == b"first"

    def test_two_concurrent_renders_to_one_path_one_wins(self, root, monkeypatch):
        target = root / "practice.wav"
        barrier = threading.Barrier(2)
        outcomes = []

        def fake(midi_bytes, output_path):
            _write_wav(output_path)
            barrier.wait(timeout=5)
            return 0.1

        monkeypatch.setattr(server, "synthesize_midi", fake)

        def run():
            try:
                server._render_to_new_file(b"midi", str(target))
                outcomes.append("ok")
            except server.ProcessingError as error:
                outcomes.append(error.error_code)

        threads = [threading.Thread(target=run) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        assert sorted(outcomes) == ["INVALID_PARAMETER", "ok"]
        assert [path.name for path in root.iterdir()] == ["practice.wav"]

    async def test_failed_synthesis_leaves_no_file(self, root, monkeypatch):
        def fail(midi_bytes, output_path):
            Path(output_path).write_bytes(b"half")
            raise server.ProcessingError("no soundfont", "SOUNDFONT_NOT_FOUND")

        monkeypatch.setattr(server, "synthesize_midi", fail)

        await call_tool("synthesize", {"musicxml": VALID_MUSICXML, "output_path": str(root / "x.wav")})

        assert list(root.iterdir()) == []

    async def test_two_default_renders_in_the_same_second_both_succeed(self, root, monkeypatch):
        monkeypatch.setattr(core_paths, "_timestamp", lambda: "20261221-120000-000000")
        monkeypatch.setattr(server, "synthesize_midi", _fake_synth())

        first = await call_tool("synthesize", {"musicxml": VALID_MUSICXML})
        second = await call_tool("synthesize", {"musicxml": VALID_MUSICXML})

        paths = [json.loads(result[0].text)["audio_path"] for result in (first, second)]
        assert paths[0] != paths[1]
        assert all(Path(path).is_file() for path in paths)


class TestStartingPitchesClipCommitsExclusively:
    def test_symlink_at_the_clip_target_is_not_followed(self, root, tmp_path, monkeypatch):
        victim = tmp_path / "victim.txt"
        victim.write_bytes(b"precious")
        target = root / "start.wav"
        monkeypatch.setattr(clip, "synthesize_midi", _fake_synth(lambda path: target.symlink_to(victim)))

        with pytest.raises(server.ProcessingError) as info:
            clip.render_clip(b"midi", str(target), seconds=0.1)

        assert info.value.error_code == "INVALID_PARAMETER"
        assert victim.read_bytes() == b"precious"
        assert [path.name for path in root.iterdir()] == ["start.wav"]
