"""recognize_sheet_to_file writes exclusively inside the output root (remediation OMR-6).

The OMR runner is replaced by a fake that writes a small MusicXML file into its own folder and
records each call, so neither oemer nor Audiveris runs.
"""

import asyncio
import json
import os
from pathlib import Path

import pytest
from sheet_music_mcp_core.output_commit import OutputCommitter

import omr_mcp.omr_engine as eng
import omr_mcp.server as srv
from omr_mcp.omr_engine import recognize_image_to_file

from .conftest import TINY_PNG

_MUSICXML = '<score-partwise><part id="P1"><measure number="1"/></part></score-partwise>'


@pytest.fixture
def root(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_OUTPUT_ROOT", str(out))
    return out.resolve()


@pytest.fixture
def image(tmp_path, monkeypatch):
    """``a.png`` outside the output root, in an input folder, with a precious ``a.musicxml`` next to it."""
    folder = tmp_path / "inbox"
    folder.mkdir()
    monkeypatch.setenv("SHEET_MUSIC_INPUT_ROOTS", str(folder))
    path = folder / "a.png"
    path.write_bytes(TINY_PNG)
    (folder / "a.musicxml").write_bytes(b"precious, do not touch")
    return path


class FakeRunner:
    def __init__(self, tmp_path: Path, during=None):
        self.calls: list[str] = []
        self._folder = tmp_path / "engine"
        self._folder.mkdir(exist_ok=True)
        self._during = during

    def __call__(self, image_path: str) -> str:
        self.calls.append(image_path)
        result = self._folder / f"result-{len(self.calls)}.musicxml"
        result.write_text(_MUSICXML, encoding="utf-8")
        if self._during is not None:
            self._during()
        return str(result)


@pytest.fixture
def runner(tmp_path, monkeypatch):
    fake = FakeRunner(tmp_path)
    monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)
    return fake


def _temporary_files(root: Path) -> list[Path]:
    return [path for path in root.rglob("*") if path.name.startswith(".tmp-")]


class TestDefaultOutput:
    def test_existing_file_next_to_the_input_is_untouched(self, root, image, runner):
        result = recognize_image_to_file(str(image))

        assert "error" not in result
        assert (image.parent / "a.musicxml").read_bytes() == b"precious, do not touch"
        written = Path(result["output_path"])
        assert written.is_relative_to(root)
        assert written.read_text(encoding="utf-8") == _MUSICXML

    def test_default_name_is_derived_from_the_input_in_the_scores_folder(self, root, image, runner):
        written = Path(recognize_image_to_file(str(image))["output_path"])

        assert written.parent == root / "scores"
        assert written.name.startswith("a-")
        assert written.suffix == ".musicxml"

    def test_two_calls_for_one_input_write_two_files(self, root, image, runner):
        first = recognize_image_to_file(str(image))["output_path"]
        second = recognize_image_to_file(str(image))["output_path"]

        assert first != second
        assert Path(first).is_file() and Path(second).is_file()

    def test_no_temporary_file_is_left_after_success(self, root, image, runner):
        recognize_image_to_file(str(image))

        assert _temporary_files(root) == []


class TestExplicitOutputFailsBeforeRecognition:
    def test_existing_target(self, root, image, runner):
        target = root / "taken.musicxml"
        target.write_bytes(b"old")

        result = recognize_image_to_file(str(image), str(target))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert "hint" in result
        assert runner.calls == []
        assert target.read_bytes() == b"old"

    def test_outside_the_output_root(self, root, image, runner, tmp_path):
        target = tmp_path / "elsewhere.musicxml"

        result = recognize_image_to_file(str(image), str(target))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert "hint" in result
        assert runner.calls == []
        assert not target.exists()

    def test_missing_parent_folder(self, root, image, runner):
        result = recognize_image_to_file(str(image), str(root / "no" / "such" / "score.musicxml"))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert "hint" in result
        assert runner.calls == []
        assert not (root / "no").exists()

    def test_parent_is_not_a_folder(self, root, image, runner):
        (root / "file").write_bytes(b"")

        result = recognize_image_to_file(str(image), str(root / "file" / "score.musicxml"))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert runner.calls == []

    @pytest.mark.skipif(not hasattr(os, "geteuid") or os.geteuid() == 0, reason="root can write anywhere")
    def test_unwritable_parent_folder(self, root, image, runner):
        locked = root / "locked"
        locked.mkdir()
        locked.chmod(0o500)
        try:
            result = recognize_image_to_file(str(image), str(locked / "score.musicxml"))
        finally:
            locked.chmod(0o700)

        assert result["error_code"] == "INVALID_PARAMETER"
        assert "hint" in result
        assert runner.calls == []

    def test_dangling_symlink_at_target(self, root, image, runner):
        link = root / "link.musicxml"
        link.symlink_to(root / "victim.musicxml")

        result = recognize_image_to_file(str(image), str(link))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert runner.calls == []
        assert not (root / "victim.musicxml").exists()


class TestExplicitOutputIsCommittedExclusively:
    def test_writes_the_requested_file(self, root, image, runner):
        target = root / "mine.musicxml"

        result = recognize_image_to_file(str(image), str(target))

        assert result["output_path"] == str(target)
        assert target.read_text(encoding="utf-8") == _MUSICXML

    def test_symlink_planted_during_recognition_is_not_followed(self, root, image, tmp_path, monkeypatch):
        target = root / "mine.musicxml"
        victim = tmp_path / "victim.musicxml"
        victim.write_bytes(b"victim")
        fake = FakeRunner(tmp_path, during=lambda: target.symlink_to(victim))
        monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)

        result = recognize_image_to_file(str(image), str(target))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert victim.read_bytes() == b"victim"
        assert target.is_symlink()
        assert _temporary_files(root) == []

    def test_file_created_during_recognition_is_not_replaced(self, root, image, tmp_path, monkeypatch):
        target = root / "mine.musicxml"
        fake = FakeRunner(tmp_path, during=lambda: target.write_bytes(b"theirs"))
        monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)

        result = recognize_image_to_file(str(image), str(target))

        assert result["error_code"] == "INVALID_PARAMETER"
        assert target.read_bytes() == b"theirs"
        assert _temporary_files(root) == []

    def test_engine_output_that_is_not_utf8_writes_no_file(self, root, image, tmp_path, monkeypatch):
        target = root / "mine.musicxml"
        broken = tmp_path / "engine" / "result-1.musicxml"
        fake = FakeRunner(tmp_path, during=lambda: broken.write_bytes(b"\xff\xfe not utf-8 \xff"))
        monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", fake)

        result = recognize_image_to_file(str(image), str(target))

        assert result["error_code"] == "PROCESSING_FAILED"
        assert not target.exists()
        assert _temporary_files(root) == []

    def test_unwritable_target_is_an_error_without_temporary_files(self, root, image, runner):
        def broken(source, target):
            raise PermissionError("no")

        result = recognize_image_to_file(
            str(image), str(root / "mine.musicxml"), committer=OutputCommitter(link=broken, copy=broken)
        )

        assert result["error_code"] == "PROCESSING_FAILED"
        assert "hint" in result
        assert not (root / "mine.musicxml").exists()
        assert _temporary_files(root) == []

    def test_engine_failure_leaves_no_file(self, root, image, monkeypatch):
        def failing(image_path):
            raise RuntimeError("engine crashed")

        monkeypatch.setitem(eng._ENGINE_RUNNERS, "oemer", failing)

        result = recognize_image_to_file(str(image))

        assert result["error_code"] == "PROCESSING_FAILED"
        scores = root / "scores"
        assert not scores.exists() or list(scores.iterdir()) == []


class TestTool:
    def test_tool_reports_the_written_path_inside_the_root(self, root, image, runner):
        result = asyncio.run(srv.call_tool("recognize_sheet_to_file", {"input_path": str(image)}))

        payload = json.loads(result[0].text)
        assert Path(payload["output_path"]).is_relative_to(root)
        assert Path(payload["output_path"]).read_text(encoding="utf-8") == _MUSICXML
        assert (image.parent / "a.musicxml").read_bytes() == b"precious, do not touch"

    def test_tool_rejects_an_existing_output_path_without_recognizing(self, root, image, runner):
        target = root / "taken.musicxml"
        target.write_bytes(b"old")

        result = asyncio.run(
            srv.call_tool("recognize_sheet_to_file", {"input_path": str(image), "output_path": str(target)})
        )

        payload = json.loads(result[0].text)
        assert payload["error_code"] == "INVALID_PARAMETER"
        assert runner.calls == []
