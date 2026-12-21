"""Tests for synth_mcp.utils."""

import os

import pytest

from synth_mcp.utils import (
    ensure_private_dir,
    generate_output_path,
    validate_tempo_factor,
)

VALID_MUSICXML = """<?xml version="1.0"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Soprano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1"></measure>
  </part>
</score-partwise>"""


class TestValidateTempoFactor:
    def test_valid_1_0(self):
        ok, err = validate_tempo_factor(1.0)
        assert ok is True
        assert err == ""

    def test_valid_lower_bound(self):
        ok, err = validate_tempo_factor(0.25)
        assert ok is True

    def test_valid_upper_bound(self):
        ok, err = validate_tempo_factor(4.0)
        assert ok is True

    def test_valid_int(self):
        ok, err = validate_tempo_factor(2)
        assert ok is True

    def test_too_slow(self):
        ok, err = validate_tempo_factor(0.1)
        assert ok is False
        assert "0.25" in err

    def test_too_fast(self):
        ok, err = validate_tempo_factor(5.0)
        assert ok is False
        assert "4.0" in err

    def test_just_below_lower_bound(self):
        ok, err = validate_tempo_factor(0.24)
        assert ok is False

    def test_just_above_upper_bound(self):
        ok, err = validate_tempo_factor(4.01)
        assert ok is False


class TestGenerateOutputPath:
    def test_returns_provided_path_inside_root(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        result = generate_output_path(str(tmp_path / "my_output.wav"))
        assert result == str((tmp_path / "my_output.wav").resolve())

    def test_rejects_provided_path_outside_root(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        with pytest.raises(ValueError):
            generate_output_path("/tmp/my_output.wav")

    def test_generates_path_in_the_output_root_when_none(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        result = generate_output_path(None)
        from pathlib import Path

        assert result.endswith(".wav")
        assert Path(result).parent == tmp_path.resolve() / "audio"

    def test_generated_paths_are_distinct(self, tmp_path, monkeypatch):
        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        first = generate_output_path(None)
        from pathlib import Path

        Path(first).write_bytes(b"x")

        assert generate_output_path(None) != first


class TestConfineOutputPath:
    def _confine(self, path, tmp_path, monkeypatch, suffixes=(".wav",)):
        from synth_mcp.utils import confine_output_path

        monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(tmp_path))
        return confine_output_path(path, suffixes)

    def test_relative_path_lands_in_root(self, tmp_path, monkeypatch):
        out = self._confine("a.wav", tmp_path, monkeypatch)
        assert out == str((tmp_path / "a.wav").resolve())

    def test_rejects_parent_traversal(self, tmp_path, monkeypatch):
        with pytest.raises(ValueError, match="inside"):
            self._confine("../escape.wav", tmp_path, monkeypatch)

    def test_rejects_absolute_path_outside_root(self, tmp_path, monkeypatch):
        with pytest.raises(ValueError, match="inside"):
            self._confine("/etc/cron.d/x.wav", tmp_path, monkeypatch)

    def test_rejects_symlink_escape(self, tmp_path, monkeypatch):
        outside = tmp_path / "outside"
        outside.mkdir()
        root = tmp_path / "root"
        root.mkdir()
        (root / "link").symlink_to(outside)
        with pytest.raises(ValueError, match="inside"):
            self._confine("link/x.wav", root, monkeypatch)

    def test_rejects_wrong_suffix(self, tmp_path, monkeypatch):
        with pytest.raises(ValueError, match="end with"):
            self._confine("notes.sh", tmp_path, monkeypatch)

    def test_rejects_existing_file(self, tmp_path, monkeypatch):
        (tmp_path / "a.wav").write_text("x")
        with pytest.raises(ValueError, match="exists"):
            self._confine("a.wav", tmp_path, monkeypatch)


class TestEnsurePrivateDir:
    def test_creates_new_dir_without_group_or_other_bits(self, tmp_path):
        out = ensure_private_dir(tmp_path / "new")
        assert out == tmp_path / "new"
        assert out.is_dir()
        assert out.stat().st_mode & 0o077 == 0

    def test_accepts_existing_private_dir(self, tmp_path):
        d = tmp_path / "private"
        d.mkdir()
        d.chmod(0o700)
        assert ensure_private_dir(d) == d

    def test_rejects_symlink(self, tmp_path):
        target = tmp_path / "target"
        target.mkdir()
        target.chmod(0o700)
        link = tmp_path / "link"
        link.symlink_to(target, target_is_directory=True)
        with pytest.raises(PermissionError, match="not a real directory"):
            ensure_private_dir(link)

    def test_rejects_world_readable_dir(self, tmp_path):
        d = tmp_path / "shared"
        d.mkdir()
        d.chmod(0o755)
        with pytest.raises(PermissionError, match="accessible to other users"):
            ensure_private_dir(d)

    def test_rejects_dir_owned_by_another_user(self, tmp_path, monkeypatch):
        import synth_mcp.utils as utils_mod

        d = tmp_path / "theirs"
        d.mkdir()
        d.chmod(0o700)
        real_uid = os.getuid()
        monkeypatch.setattr(utils_mod.os, "getuid", lambda: real_uid + 1)
        with pytest.raises(PermissionError, match="owned by another user"):
            ensure_private_dir(d)

    def test_rejects_file_path(self, tmp_path):
        f = tmp_path / "file"
        f.write_text("x")
        with pytest.raises(FileExistsError):
            ensure_private_dir(f)


class TestOutputSuffix:
    """SYN-8: synthesize writes WAV data, so only a .wav output_path is accepted."""

    @pytest.mark.parametrize("name", ["track.mid", "track.midi", "track.MID"])
    def test_midi_suffix_is_rejected(self, tmp_path, name):
        with pytest.raises(ValueError, match=r"\.wav"):
            generate_output_path(str(tmp_path / name))

    async def test_synthesize_with_a_midi_path_is_invalid_and_writes_nothing(self, tmp_path, monkeypatch):
        import json

        from synth_mcp.server import call_tool

        from .midi_helpers import fake_render, fixture

        monkeypatch.setattr("synth_mcp.server.synthesize_midi", fake_render)
        target = tmp_path / "track.mid"
        result = await call_tool("synthesize", {"musicxml": fixture("satb_4bars.musicxml"), "output_path": str(target)})

        assert json.loads(result[0].text)["error_code"] == "INVALID_PARAMETER"
        assert not target.exists()

    async def test_schema_says_wav(self):
        from synth_mcp.server import list_tools

        tool = next(t for t in await list_tools() if t.name == "synthesize")
        assert ".wav" in tool.input_schema["properties"]["output_path"]["description"]
